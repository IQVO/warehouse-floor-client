import { describe, expect, it } from "vitest";
import { CommandRunner } from "../lib/commands";
import { Connectivity } from "../lib/connectivity";
import { Outbox } from "../lib/outbox";
import { MemoryStore } from "../lib/storage";
import { CLAIMABLE_TASK_TYPES, FULFILLMENT_BASE, TASK_TYPES, SHORTAGE_REASONS, fulfillmentApi } from "./fulfillmentExecution";
import { ANSWERS, EQUIPMENT_BASE, OUT_OF_SERVICE_REASONS, SESSION_END_REASONS, UNIT_STATUSES, equipmentManagementApi, equipmentReads } from "./equipmentManagement";
import { UNIT_CODE } from "../features/equipment/unitScan";
import { EQUIPMENT_PROBLEM_CODES } from "./equipmentMessages";
import { PROBLEM_CODES } from "./problemMessages";
import { INVENTORY_BASE, inventoryReads, inventoryStorageApi } from "./inventoryStorage";
import { INVENTORY_PROBLEM_CODES } from "./inventoryMessages";
import { CARTON_DISCREPANCY_KINDS, RECEIVING_BASE, inboundReceivingApi, receivingReads } from "./inboundReceiving";
import {
  LOAD_STATES, PURPOSES, REJECTION_REASONS, SEAL_CLASSES, TRAILER_KINDS, YARD_BASE, yardManagementApi, yardReads, type CheckInRequest,
} from "./yardManagement";
import { buildCheckIn, buildReject, emptyCheckIn, emptyReject, emptyTrailer } from "../features/yard/checkInRules";
import { buildScanRequest } from "../features/receiving/scanToRequest";
import {
  NOT_YET_IN_CI, SERVICES, availableSpecs, componentSchema, enumOf, itemsOf, judgeRequest, loadSpec, propertyOf, requestSchema, specDir, validateSchema, type Json, type SentRequest, type Service, type Spec,
} from "../test/openapi";

// API contract: every request this client can send, judged against the producer's OpenAPI document (apis/openapi.yaml
// of fulfillment-execution, inbound-receiving, yard-management, equipment-management, inventory-storage; see src/test/openapi.ts for where they are read from).
// The client is a Conformist: when a producer changes the contract, this is the test that says so, before an operator does.
//
// CI (job `api-contract`) checks the producers out beside this repo and sets FLOOR_CONTRACT_REQUIRED=1, so a missing
// spec fails there. Anywhere else a missing spec skips these cases (the oracle itself is tested in openapiOracle.test.ts).

const required = process.env.FLOOR_CONTRACT_REQUIRED === "1";
const present = availableSpecs();
const BASES: Record<Service, string> = { "fulfillment-execution": FULFILLMENT_BASE, "inbound-receiving": RECEIVING_BASE, "yard-management": YARD_BASE, "equipment-management": EQUIPMENT_BASE, "inventory-storage": INVENTORY_BASE };

if (required) {
  describe("producer specs are present (FLOOR_CONTRACT_REQUIRED=1)", () => {
    it.each(SERVICES.filter((s) => !NOT_YET_IN_CI.includes(s)))("%s", (service) => {
      expect(present, `no apis/openapi.yaml for ${service} under ${specDir()}: check the producers out beside this repo, or set FLOOR_SPEC_DIR`).toContain(service);
    });
  });
}

/** A device that records every request it sends and answers 204 (or the page the read test scripts). */
function device() {
  const sent: SentRequest[] = [];
  let pages: Json[] = [];
  const fetchFn = (async (input: string, init: RequestInit = {}) => {
    sent.push({ method: String(init.method ?? "GET"), url: input, headers: new Headers(init.headers), body: typeof init.body === "string" ? init.body : undefined });
    const page = pages.shift();
    return page === undefined ? new Response(null, { status: 204 }) : new Response(JSON.stringify(page), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as unknown as typeof fetch;
  // The runner's own key generator (not a test double): the key it mints must satisfy the spec's header schema.
  const runner = new CommandRunner({ outbox: new Outbox(new MemoryStore()), connectivity: new Connectivity(true), fetchFn: () => fetchFn });
  return { sent, fetchFn, runner, script: (...p: Json[]) => (pages = p) };
}
type Device = ReturnType<typeof device>;

const T = (unitNumber: string, extra: Json = {}) => ({ unitNumber, kind: "DRY_VAN", loadState: "LOADED", ...extra });
const ID = "20260101T120000.000000000";
const SESSION = "0194f3c2-7b1a-7c3e-aa5d-000000000001";

function check(over: Partial<CheckInRequest>): CheckInRequest {
  return { siteId: "WH1", carrier: "Acme Freight", tractorPlate: "ABC1234", purpose: "DROP", ...over } as CheckInRequest;
}

/** Every command this client sends, with the variants of its body, per service. */
const COMMANDS: Record<Service, Record<string, (d: Device) => Promise<unknown>>> = {
  "fulfillment-execution": {
    "register station": (d) => fulfillmentApi(d.runner).registerStation({ stationId: "station-1", capabilities: ["pick", "pack"] }),
    "register station with a location": (d) => fulfillmentApi(d.runner).registerStation({ stationId: "station-1", capabilities: ["pick"], locationCode: "WH1-STOR-AMB-A07-01-01-A" }),
    "check in": (d) => fulfillmentApi(d.runner).checkIn("station-1", "worker-42"),
    "check out": (d) => fulfillmentApi(d.runner).checkOut("station-1"),
    ...Object.fromEntries(CLAIMABLE_TASK_TYPES.map((t) => [`claim next ${t}`, (d: Device) => fulfillmentApi(d.runner).claimNext("station-1", t)])),
    "renew lease": (d) => fulfillmentApi(d.runner).renewLease(ID, "station-1"),
    "pick scan (one each)": (d) => fulfillmentApi(d.runner).confirmPickScan(ID, "station-1", "00012345678905", "scan-1"),
    "pick scan (12 cases)": (d) => fulfillmentApi(d.runner).confirmPickScan(ID, "station-1", "10012345678902", "scan-2", 12),
    "break case": (d) => fulfillmentApi(d.runner).breakCase(ID, "station-1"),
    "report a short pick the task names": (d) => fulfillmentApi(d.runner).reportPickShortage(ID, "station-1", { reason: "INSUFFICIENT", pickedQuantity: 4 }),
    ...Object.fromEntries(SHORTAGE_REASONS.map((reason) => [`report a short pick with bin and SKU: ${reason}`, (d: Device) => fulfillmentApi(d.runner).reportPickShortage(ID, "station-1", { reason, pickedQuantity: 0, binId: "WH1-PCK-A01-01-01-A", sku: "SKU-1" })])),
    "complete a pick": (d) => fulfillmentApi(d.runner).completeTask(ID, "station-1"),
    "complete a relocation": (d) => fulfillmentApi(d.runner).completeTask(ID, "station-1", { quantity: 6, fromBin: "WH1-FWD-A01-01-01-A", toBin: "WH1-FWD-A01-01-02-A" }),
    "complete a replenishment": (d) => fulfillmentApi(d.runner).completeTask(ID, "station-1", { quantity: 24 }),
  },
  "inbound-receiving": {
    "scan an SSCC": (d) => inboundReceivingApi(d.runner).receiveScan("rcpt-1", "s1", { kind: "SSCC", id: "340123450000000017" }),
    "scan an SSCC with a mixed-carton audit": (d) => inboundReceivingApi(d.runner).receiveScan("rcpt-1", "s2", { kind: "SSCC", id: "340123450000000024", countedContents: [{ sku: "SKU-1", qty: 4 }] }),
    "scan cases": (d) => inboundReceivingApi(d.runner).receiveScan("rcpt-1", "s3", { kind: "CASE_GTIN", id: "13041090004824", qty: 3 }),
    "scan items with lot and expiry": (d) => inboundReceivingApi(d.runner).receiveScan("rcpt-1", "s4", { kind: "EACH_GTIN", id: "03041090004827", qty: 2, lot: "L-9", expiry: "2027-06-30" }),
    "close the receipt": (d) => inboundReceivingApi(d.runner).closeReceipt("rcpt-1"),
  },
  "yard-management": {
    "check in a live unload with an appointment": (d) => yardManagementApi(d.runner).checkInVisit(check({ purpose: "LIVE_UNLOAD", appointmentId: "appt-1", trailers: [T("TRL-4471", { sealNumber: "S-100", sealClass: "H" })] as never })),
    "check in a bobtail": (d) => yardManagementApi(d.runner).checkInVisit(check({ purpose: "BOBTAIL" })),
    "check in a drop of two trailers": (d) => yardManagementApi(d.runner).checkInVisit(check({ purpose: "DROP", trailers: [T("TRL-1"), T("TRL-2", { kind: "REEFER", loadState: "EMPTY" })] as never })),
    ...Object.fromEntries(REJECTION_REASONS.map((reason) => [`reject at the gate: ${reason}`, (d: Device) => yardManagementApi(d.runner).rejectAtGate({ siteId: "WH1", carrier: "Acme", tractorPlate: "ABC1234", reason })])),
    "check out with trailers": (d) => yardManagementApi(d.runner).checkOutVisit("visit-1", ["trl-1", "trl-2"]),
    "check out leaving the trailer": (d) => yardManagementApi(d.runner).checkOutVisit("visit-1", []),
    "claim the next move": (d) => yardManagementApi(d.runner).claimNextMove("WH1", "host-1"),
    "complete a move at the planned place": (d) => yardManagementApi(d.runner).completeMove("mv-1", { hostlerRef: "host-1" }),
    "complete a move somewhere else": (d) => yardManagementApi(d.runner).completeMove("mv-1", { actualLocation: { kind: "DOOR", code: "WH1-DOCK-IN-03" }, deviationNote: "door 2 jammed" }),
    "start door work": (d) => yardManagementApi(d.runner).startDoorWork("trl-1"),
    "complete door work, load state left to the service": (d) => yardManagementApi(d.runner).completeDoorWork("trl-1"),
    ...Object.fromEntries(LOAD_STATES.map((s) => [`complete door work: ${s}`, (d: Device) => yardManagementApi(d.runner).completeDoorWork("trl-1", s)])),
  },
  "equipment-management": {
    "sign on from a station": (d) => equipmentManagementApi(d.runner).signOn("WH1", "RT-01", "worker-42", "station-1"),
    "sign on without a station": (d) => equipmentManagementApi(d.runner).signOn("WH1", "RT-01", "worker-42"),
    "pre-use inspection, every answer": (d) => equipmentManagementApi(d.runner).submitInspection("WH1", "RT-01", { associate_id: "worker-42", template_version: 1, answers: { horn: "OK", brakes: "DEFECT", mirror: "NOT_APPLICABLE" } }),
    "sign off": (d) => equipmentManagementApi(d.runner).signOff(SESSION, "RT-01"),
    "report a defect": (d) => equipmentManagementApi(d.runner).reportDefect("WH1", "RT-01", SESSION),
  },
  "inventory-storage": {
    "record an empty bin": (d) => inventoryStorageApi(d.runner).recordCycleCount({ id: "ct-1", binId: "WH1-STOR-AMB-A01-01-01-A" }, 0),
  },
};

/** Every read this client makes. `script` queues answers so a cursor is followed. */
const READS: Record<Service, Record<string, (d: Device) => Promise<unknown>>> = {
  "fulfillment-execution": {},
  "inbound-receiving": {
    "get a receipt": (d) => receivingReads.getReceipt("rcpt-1", d.fetchFn),
    "list the open receipts, following the cursor": (d) => (d.script({ items: [], nextCursor: "abc/+=" }, { items: [] }), receivingReads.listOpenReceipts(d.fetchFn)),
    "get a carton label": (d) => receivingReads.getCartonLabel("rcpt-1", "LPN-1", d.fetchFn),
  },
  "yard-management": {
    "list visits (site, state, plate), following the cursor": (d) => (d.script({ items: [], nextCursor: "c1" }, { items: [] }), yardReads.listVisits({ siteId: "WH1", state: "CHECKED_IN", tractorPlate: "ABC1234" }, d.fetchFn)),
    "get a visit": (d) => yardReads.getVisit("visit-1", d.fetchFn),
    "list trailers (site, state, unit, location)": (d) => yardReads.listTrailers({ siteId: "WH1", state: "DOCKED", unitNumber: "TRL-1", locationCode: "WH1-DOCK-IN-01" }, d.fetchFn),
    "get a trailer": (d) => yardReads.getTrailer("trl-1", d.fetchFn),
    "list moves (site, state, trailer)": (d) => yardReads.listMoves({ siteId: "WH1", state: "CLAIMED", trailerId: "trl-1" }, d.fetchFn),
  },
  "equipment-management": {
    "get a unit": (d) => equipmentReads.getUnit("WH1", "RT-01", d.fetchFn),
    "list the available units of a site, following the cursor": (d) => (d.script({ items: [], nextCursor: "c1" }, { items: [] }), equipmentReads.listUnits("WH1", { status: "AVAILABLE" }, d.fetchFn)),
    "list the types, following the cursor": (d) => (d.script({ items: [], nextCursor: "c1" }, { items: [] }), equipmentReads.listTypes(d.fetchFn)),
    "get a type": (d) => equipmentReads.getType("reach-truck", d.fetchFn),
    "get a version of a checklist": (d) => equipmentReads.getChecklist("pre-use", 1, d.fetchFn),
    "get a session": (d) => equipmentReads.getSession(SESSION, d.fetchFn),
    "list the active sessions of an associate": (d) => (d.script({ items: [] }), equipmentReads.activeSessions("WH1", "worker-42", d.fetchFn)),
  },
  "inventory-storage": {
    "list a site's open count tasks, following the cursor": (d) => (d.script({ items: [], nextCursor: "c1" }, { items: [] }), inventoryReads.listOpenCountTasks("WH1", d.fetchFn)),
  },
};

function below(service: Service, sent: SentRequest[]): SentRequest[] {
  return sent.map((r) => {
    expect(r.url.startsWith(`${BASES[service]}/`), `${r.method} ${r.url} is not under ${BASES[service]}`).toBe(true);
    return { ...r, url: r.url.slice(BASES[service].length) };
  });
}

describe.each(SERVICES)("API contract: %s", (service) => {
  const skip = !present.includes(service) && (!required || NOT_YET_IN_CI.includes(service));
  const spec = (): Spec => loadSpec(service);

  describe.skipIf(skip).each(Object.entries(COMMANDS[service]))("command: %s", (_name, run) => {
    it("is an operation of the spec with a body, parameters and headers the spec accepts, and the key it mints fits the key schema", async () => {
      const d = device();
      await run(d);
      expect(d.sent).toHaveLength(1);
      expect(judgeRequest(spec(), below(service, d.sent)[0] as SentRequest)).toEqual([]);
    });
  });

  describe.skipIf(skip).each(Object.entries(READS[service]))("read: %s", (_name, run) => {
    it("is a GET of the spec, with only declared query parameters inside their bounds", async () => {
      const d = device();
      await run(d);
      expect(d.sent.length).toBeGreaterThan(0);
      for (const r of below(service, d.sent)) expect(judgeRequest(spec(), r)).toEqual([]);
    });
  });
});

const KEY = { "Idempotency-Key": "k-1", "Content-Type": "application/json" };

describe.skipIf(!present.includes("yard-management") && !required)("API contract: yard value lists and forms", { timeout: 60_000 }, () => {
  const yard = () => loadSpec("yard-management");
  const checkInBody = () => requestSchema(yard(), "POST", "/visits");
  const trailerIn = () => itemsOf(yard(), propertyOf(yard(), checkInBody(), "trailers"));
  const allowed = (schema: Json | undefined, prop: string): unknown[] => enumOf(yard(), propertyOf(yard(), schema, prop)) ?? [];

  it("the purposes and rejection reasons the client offers are in the spec", () => {
    expect(allowed(checkInBody(), "purpose")).toEqual(expect.arrayContaining([...PURPOSES]));
    expect(allowed(requestSchema(yard(), "POST", "/visit-rejections"), "reason")).toEqual(expect.arrayContaining([...REJECTION_REASONS]));
  });

  it("trailer kind, load state and seal class (check-in trailers[])", () => {
    expect(trailerIn(), "check-in trailers[] has an item schema").toBeDefined();
    expect(allowed(trailerIn(), "kind")).toEqual(expect.arrayContaining([...TRAILER_KINDS]));
    expect(allowed(trailerIn(), "loadState")).toEqual(expect.arrayContaining([...LOAD_STATES]));
    expect(allowed(trailerIn(), "sealClass")).toEqual(expect.arrayContaining([...SEAL_CLASSES]));
  });

  it("every check-in the form can build, for any purpose, kind, load state and seal class, is a valid VisitCheckInRequest", () => {
    const trailer = (kind: string, loadState: string, sealClass: string) => ({ ...emptyTrailer("TRL-4471"), kind, loadState, sealNumber: "S-1", sealClass }) as never;
    let built = 0;
    for (const purpose of PURPOSES) {
      const brings = purpose !== "BOBTAIL" && purpose !== "PICKUP";
      for (const kind of TRAILER_KINDS) for (const loadState of LOAD_STATES) for (const sealClass of [...SEAL_CLASSES, ""]) {
        const result = buildCheckIn("WH1", { ...emptyCheckIn, carrier: "Acme", tractorPlate: "abc1234", purpose, trailers: brings ? [trailer(kind, loadState, sealClass)] : [] });
        expect(result.ok, `${purpose} ${kind} ${loadState} ${sealClass}`).toBe(true);
        if (!result.ok) continue;
        built += 1;
        expect(judgeRequest(yard(), { method: "POST", url: "/visits", headers: new Headers(KEY), body: JSON.stringify(result.body) })).toEqual([]);
      }
    }
    expect(built).toBe(PURPOSES.length * TRAILER_KINDS.length * LOAD_STATES.length * (SEAL_CLASSES.length + 1));
  });

  it("every gate rejection the form can build is a valid VisitRejectionRequest", () => {
    for (const reason of REJECTION_REASONS) {
      const result = buildReject("WH1", { ...emptyReject, carrier: "Acme", tractorPlate: "abc1234", reason });
      expect(result.ok).toBe(true);
      if (result.ok) expect(judgeRequest(yard(), { method: "POST", url: "/visit-rejections", headers: new Headers(KEY), body: JSON.stringify(result.body) })).toEqual([]);
    }
  });
});

describe.skipIf(!present.includes("inbound-receiving") && !required)("API contract: receiving scans built from what the operator scanned", () => {
  const receiving = () => loadSpec("inbound-receiving");
  const SSCC = "340123450000000017";

  it.each([
    ["a carton SSCC", SSCC, "carton", 1, []],
    ["a case GTIN counted in cases", "13041090004824", "case", 3, []],
    ["an item barcode with lot and expiry", "(01)03041090004827(10)L-9(17)270630", "each", 2, []],
    ["a mixed carton with counted contents", SSCC, "carton", 1, [{ sku: "SKU-1", qty: "4" }]],
  ] as const)("%s", (_name, raw, mode, count, audit) => {
    const built = buildScanRequest(raw, mode, count, audit.map((a) => ({ ...a })));
    expect(built.ok).toBe(true);
    if (built.ok) expect(judgeRequest(receiving(), { method: "POST", url: "/receipts/rcpt-1/scans", headers: new Headers(KEY), body: JSON.stringify(built.request) })).toEqual([]);
  });

  it("the carton discrepancy kinds the client has copy for are named by the spec", () => {
    const text = JSON.stringify(receiving().doc);
    for (const kind of CARTON_DISCREPANCY_KINDS) expect(text, `${kind} is not mentioned anywhere in the spec`).toContain(kind);
  });
});

describe.skipIf(!present.includes("fulfillment-execution") && !required)("API contract: task types", () => {
  it("every claimable task type is an AnyTaskType of the spec; the one the spec does not list is named", () => {
    const spec = loadSpec("fulfillment-execution");
    const any = enumOf(spec, componentSchema(spec, "AnyTaskType")) ?? [];
    expect(any).toEqual(expect.arrayContaining([...CLAIMABLE_TASK_TYPES]));
    // BREAK_CASE is a task type the client handles (ADR 0054) that AnyTaskType did not list when this was written:
    // task-claims is therefore never offered for it. If the spec adds it, this test says to revisit that.
    const unlisted = TASK_TYPES.filter((t) => !any.includes(t));
    expect(unlisted).toEqual(any.includes("BREAK_CASE") ? [] : ["BREAK_CASE"]);
  });
});

describe.skipIf(!present.includes("equipment-management") && !required)("API contract: equipment value lists and words", () => {
  const spec = () => loadSpec("equipment-management");
  const schemaEnum = (name: string) => enumOf(spec(), componentSchema(spec(), name)) ?? [];

  it("the unit statuses, out-of-service reasons, answers and session end reasons this build has words for are the spec's", () => {
    expect(schemaEnum("UnitStatus")).toEqual(expect.arrayContaining([...UNIT_STATUSES]));
    expect(schemaEnum("OutOfServiceReason")).toEqual(expect.arrayContaining([...OUT_OF_SERVICE_REASONS]));
    expect(schemaEnum("Answer")).toEqual(expect.arrayContaining([...ANSWERS]));
    expect(schemaEnum("SessionEndReason")).toEqual(expect.arrayContaining([...SESSION_END_REASONS]));
  });

  it("a status, reason or answer the spec lists that the client has no words for is named, so a new value is a decision", () => {
    expect(schemaEnum("UnitStatus").filter((v) => !UNIT_STATUSES.includes(v as never))).toEqual([]);
    expect(schemaEnum("OutOfServiceReason").filter((v) => !OUT_OF_SERVICE_REASONS.includes(v as never))).toEqual([]);
    expect(schemaEnum("Answer").filter((v) => !ANSWERS.includes(v as never))).toEqual([]);
    expect(schemaEnum("SessionEndReason").filter((v) => !SESSION_END_REASONS.includes(v as never))).toEqual([]);
  });

  it("every problem slug this build has equipment copy for is named by the spec", () => {
    const text = JSON.stringify(spec().doc);
    for (const slug of EQUIPMENT_PROBLEM_CODES) expect(text, `${slug} is not mentioned anywhere in the spec`).toContain(slug);
  });

  it("the unit codes the scan field accepts are the spec's UnitCode: same pattern, same length", () => {
    const unitCode = componentSchema(spec(), "UnitCode");
    expect(new RegExp(String(unitCode.pattern)).source).toBe(UNIT_CODE.source.replace("{0,31}", "*"));
    expect(unitCode.maxLength).toBe(32);
    for (const code of ["RT-01", "a", "A.b_c-9", "x".repeat(32)]) expect(validateSchema(spec(), unitCode, code), code).toEqual([]);
    for (const code of ["-x", "x".repeat(33), "a b", ""]) expect(validateSchema(spec(), unitCode, code), code).not.toEqual([]);
  });

  it("the sign-off takes no reason from this client: the body is optional and the default is the operator's own sign-off", () => {
    const body = requestSchema(spec(), "POST", "/equipment-sessions/s-1/sign-offs");
    expect(body, "sign-off has a JSON body schema").toBeDefined();
    expect(enumOf(spec(), propertyOf(spec(), body, "reason_code"))).toContain("OPERATOR");
    expect(requestSchema(spec(), "POST", "/sites/WH1/equipment-units/RT-01/defect-reports"), "the defect report takes no body").toBeUndefined();
  });
});

describe.skipIf(!present.includes("fulfillment-execution") && !required)("API contract: the claim refusal for equipment", () => {
  it("equipment-required is named by fulfillment-execution's spec, and so is every other slug this build has station and task copy for that the spec names", () => {
    const text = JSON.stringify(loadSpec("fulfillment-execution").doc);
    expect(text).toContain("/equipment-required");
    expect(PROBLEM_CODES).toContain("equipment-required");
    expect(text).toContain("/task-not-claimed");
  });
});

describe.skipIf(!present.includes("inventory-storage"))("API contract: count words", () => {
  it("every problem slug this build has count copy for is named by the spec", () => {
    const text = JSON.stringify(loadSpec("inventory-storage").doc);
    for (const slug of INVENTORY_PROBLEM_CODES) expect(text, `${slug} is not mentioned anywhere in the spec`).toContain(slug);
  });
});
