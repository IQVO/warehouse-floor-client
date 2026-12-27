import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The stub is what the browser flow (scripts/e2e-yard-flow.mjs) and local work run
 * against, so every yard endpoint it stands in for is driven here over real HTTP.
 * Shapes are checked against the required properties of apis/openapi.yaml.
 */
const Y = "/api/yard-management";
const REQUIRED = {
  visit: ["visitId", "siteId", "carrier", "tractorPlate", "purpose", "state", "trailersIn", "trailersOut", "arrivedAt", "version"],
  trailer: ["trailerId", "siteId", "unitNumber", "kind", "loadState", "state", "seal", "asnNumbers", "arrivedAt", "version"],
  move: ["moveId", "siteId", "trailerId", "performer", "to", "reason", "priority", "state", "requestedAt", "version"],
};

interface Stub {
  proc: ChildProcess;
  base: string;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function start(leaseMs: number): Promise<Stub> {
  const port = await freePort();
  const proc = spawn(process.execPath, ["scripts/stub-api.mjs"], { env: { ...process.env, STUB_PORT: String(port), STUB_LEASE_MS: String(leaseMs) }, stdio: ["ignore", "pipe", "inherit"] });
  await new Promise<void>((resolve, reject) => {
    proc.stdout?.on("data", (d: Buffer) => d.toString().includes("stub fulfillment-execution") && resolve());
    proc.on("exit", (code) => reject(new Error(`stub exited ${code}`)));
  });
  return { proc, base: `http://localhost:${port}` };
}

let n = 0;
async function call(stub: Stub, method: string, path: string, body?: unknown, key?: string) {
  const res = await fetch(`${stub.base}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(method === "POST" ? { "Idempotency-Key": key ?? `k-${++n}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, json: text === "" ? undefined : JSON.parse(text), type: res.headers.get("content-type") };
}

const has = (o: unknown, keys: string[]) => keys.every((k) => k in (o as object));
const problemSlug = (j: { type: string }) => j.type.split("/").pop();

let stub: Stub;
let shortLease: Stub;
beforeAll(async () => {
  [stub, shortLease] = await Promise.all([start(300_000), start(200)]);
}, 30_000);
afterAll(() => {
  stub.proc.kill();
  shortLease.proc.kill();
});

const checkIn = (body: object, key?: string) =>
  call(stub, "POST", `${Y}/visits`, { siteId: "WH1", carrier: "Acme", tractorPlate: "ABC1234", ...body }, key);
const trailerIn = (unitNumber: string, extra: object = {}) => ({ unitNumber, kind: "DRY_VAN", loadState: "LOADED", ...extra });

describe("stub-api: yard-management", () => {
  it("serves the whole live-unload day: check in, arrive, door work, check out", async () => {
    await call(stub, "POST", "/__stub/reset");
    const ci = await checkIn({ purpose: "LIVE_UNLOAD", appointmentId: "appt-stub-1", trailers: [trailerIn("UNL-1", { sealNumber: "SEAL-100" })] });
    expect(ci.status).toBe(201);
    expect(has(ci.json, ["visit", "trailers", "moves"])).toBe(true);
    expect(has(ci.json.visit, REQUIRED.visit)).toBe(true);
    expect(has(ci.json.trailers[0], REQUIRED.trailer)).toBe(true);
    const mv = ci.json.moves[0];
    expect(has(mv, REQUIRED.move)).toBe(true);
    expect(mv).toMatchObject({ performer: "VISITING_DRIVER", state: "CLAIMED", reason: "TO_DOOR", to: { kind: "DOOR", code: "WH1-DOCK-IN-01" }, from: null });
    expect(ci.json.trailers[0].asnNumbers).toEqual(["ASN-2001"]);

    const arrived = await call(stub, "POST", `${Y}/moves/${mv.moveId}/completions`, { actualLocation: mv.to });
    expect(arrived.status).toBe(200);
    expect(arrived.json).toMatchObject({ state: "COMPLETED", actualLocation: mv.to });

    const docked = await call(stub, "GET", `${Y}/trailers?siteId=WH1&state=DOCKED`);
    expect(docked.json.items).toHaveLength(1);
    expect(docked.json.items[0]).toMatchObject({ unitNumber: "UNL-1", doorWork: "WAITING", location: mv.to, openMoveId: null });
    const tid = docked.json.items[0].trailerId;

    expect((await call(stub, "POST", `${Y}/trailers/${tid}/door-work-completions`, {})).json).toSatisfy((j: { type: string }) => problemSlug(j) === "illegal-transition");
    const started = await call(stub, "POST", `${Y}/trailers/${tid}/door-work-starts`);
    expect(started.json.doorWork).toBe("IN_PROGRESS");

    const visitId = ci.json.visit.visitId;
    const early = await call(stub, "POST", `${Y}/visits/${visitId}/check-outs`, { trailersOut: [{ trailerId: tid }] });
    expect(early.status).toBe(409);
    expect(problemSlug(early.json)).toBe("trailer-not-released");

    const done = await call(stub, "POST", `${Y}/trailers/${tid}/door-work-completions`, { loadState: "EMPTY" });
    expect(done.json).toMatchObject({ doorWork: "DONE", loadState: "EMPTY" });

    const out = await call(stub, "POST", `${Y}/visits/${visitId}/check-outs`, { trailersOut: [{ trailerId: tid }] });
    expect(out.status).toBe(200);
    expect(out.json).toMatchObject({ state: "CHECKED_OUT", trailersOut: [tid] });
    expect((await call(stub, "GET", `${Y}/trailers/${tid}`)).json.state).toBe("DEPARTED");
    expect(problemSlug((await call(stub, "POST", `${Y}/visits/${visitId}/check-outs`, { trailersOut: [] })).json)).toBe("illegal-transition");
    expect((await call(stub, "GET", `${Y}/visits/${visitId}`)).json.state).toBe("CHECKED_OUT");
  });

  it("sends a walk-in to a holding spot, a taken door to a yard spot, and refuses what the rules refuse", async () => {
    await call(stub, "POST", "/__stub/reset");
    const walkIn = await checkIn({ purpose: "DROP", trailers: [trailerIn("WALK-1")] });
    expect(walkIn.json.moves[0]).toMatchObject({ reason: "TO_HOLDING", to: { kind: "SPOT", code: "WH1-HOLD-01" } });
    const second = await checkIn({ tractorPlate: "ZZZ1", purpose: "LIVE_UNLOAD", appointmentId: "appt-stub-2", trailers: [trailerIn("APPT-2")] });
    expect(second.json.moves[0].to.code).toBe("WH1-DOCK-IN-02");
    const taken = await checkIn({ tractorPlate: "ZZZ2", purpose: "LIVE_UNLOAD", appointmentId: "appt-stub-2", trailers: [trailerIn("APPT-3")] });
    expect(taken.json.moves[0]).toMatchObject({ reason: "TO_SPOT" });

    const slug = async (body: object) => problemSlug((await checkIn(body)).json);
    expect(await slug({ purpose: "DROP", trailers: [trailerIn("OTHER")] })).toBe("visit-already-open");
    expect(await slug({ tractorPlate: "Q1", purpose: "DROP", trailers: [trailerIn("WALK-1")] })).toBe("trailer-already-on-site");
    expect(await slug({ tractorPlate: "Q2", purpose: "DROP", appointmentId: "appt-nope", trailers: [trailerIn("Q2U")] })).toBe("unknown-appointment");
    expect(await slug({ tractorPlate: "Q3", purpose: "DROP", appointmentId: "appt-stub-1", trailers: [trailerIn("Q3A"), trailerIn("Q3B")] })).toBe("unknown-appointment");
    expect(await slug({ tractorPlate: "Q4", purpose: "DROP", trailers: [] })).toBe("validation");
    const bob = await checkIn({ tractorPlate: "BOB", purpose: "BOBTAIL" });
    expect(bob.json).toMatchObject({ trailers: [], moves: [] });
  });

  it("refuses with no-free-spot and persists nothing", async () => {
    await call(stub, "POST", "/__stub/reset");
    const many = ["A", "B", "C", "D", "E", "F"].map((u) => trailerIn(`FULL-${u}`));
    const r = await checkIn({ purpose: "DROP", trailers: many });
    expect(r.status).toBe(409);
    expect(problemSlug(r.json)).toBe("no-free-spot");
    expect((await call(stub, "GET", `${Y}/trailers?siteId=WH1`)).json.items).toHaveLength(1); // the seeded one
    expect((await call(stub, "GET", `${Y}/visits?siteId=WH1`)).json.items).toHaveLength(0);
  });

  it("replays a repeated Idempotency-Key, refuses a changed body, and demands a key", async () => {
    await call(stub, "POST", "/__stub/reset");
    const body = { purpose: "BOBTAIL" };
    const first = await checkIn(body, "same-key");
    const replay = await checkIn(body, "same-key");
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotency-replayed")).toBe("true");
    expect(replay.json.visit.visitId).toBe(first.json.visit.visitId);
    expect((await call(stub, "GET", `${Y}/visits?siteId=WH1`)).json.items).toHaveLength(1);
    expect(problemSlug((await checkIn({ purpose: "BOBTAIL", carrier: "Other" }, "same-key")).json)).toBe("idempotency-key-reused");
    const noKey = await fetch(`${stub.base}${Y}/visits`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    expect(noKey.status).toBe(400);
  });

  it("runs the hostler's day: claim, busy, complete with a place and a reason, occupied", async () => {
    await call(stub, "POST", "/__stub/reset");
    expect((await call(stub, "POST", `${Y}/moves/claims`, { siteId: "WH1" })).status).toBe(400);
    const claimed = await call(stub, "POST", `${Y}/moves/claims`, { siteId: "WH1", hostlerRef: "host-1" });
    expect(claimed.status).toBe(201);
    expect(has(claimed.json, REQUIRED.move)).toBe(true);
    expect(claimed.json).toMatchObject({ performer: "HOSTLER", state: "CLAIMED", hostlerRef: "host-1", reason: "RELOCATE", priority: { band: 3 } });
    expect(Date.parse(claimed.json.leaseExpiresAt)).toBeGreaterThan(Date.now());

    expect(problemSlug((await call(stub, "POST", `${Y}/moves/claims`, { siteId: "WH1", hostlerRef: "host-1" })).json)).toBe("hostler-busy");
    expect(problemSlug((await call(stub, "POST", `${Y}/moves/claims`, { siteId: "WH1", hostlerRef: "host-2" })).json)).toBe("no-claimable-move");
    expect((await call(stub, "GET", `${Y}/moves?siteId=WH1&state=CLAIMED`)).json.items.map((m: { moveId: string }) => m.moveId)).toEqual([claimed.json.moveId]);

    const path = `${Y}/moves/${claimed.json.moveId}/completions`;
    expect(problemSlug((await call(stub, "POST", path, { hostlerRef: "host-2" })).json)).toBe("not-lease-holder");
    expect(problemSlug((await call(stub, "POST", path, { hostlerRef: "host-1", actualLocation: { kind: "SPOT", code: "WH1-YARD-04" } })).json)).toBe("unexplained-destination");
    expect(problemSlug((await call(stub, "POST", path, { hostlerRef: "host-1", actualLocation: { kind: "SPOT", code: "NOPE" }, deviationNote: "x" })).json)).toBe("unknown-location");
    const done = await call(stub, "POST", path, { hostlerRef: "host-1", actualLocation: { kind: "SPOT", code: "WH1-YARD-04" }, deviationNote: "03 was blocked" });
    expect(done.json).toMatchObject({ state: "COMPLETED", actualLocation: { code: "WH1-YARD-04" } });
    expect(problemSlug((await call(stub, "POST", path, { hostlerRef: "host-1" })).json)).toBe("illegal-transition");
    const parked = await call(stub, "GET", `${Y}/trailers?siteId=WH1&locationCode=WH1-YARD-04`);
    expect(parked.json.items[0]).toMatchObject({ unitNumber: "SEED-TRL-1", state: "PARKED" });
  });

  it("refuses a place that is taken, and queues a FROM_DOOR move for a dropped trailer", async () => {
    await call(stub, "POST", "/__stub/reset");
    const drop = await checkIn({ purpose: "DROP", appointmentId: "appt-stub-1", trailers: [trailerIn("DROP-1")] });
    const arrive = drop.json.moves[0];
    // WH1-YARD-01 holds the seeded trailer.
    const taken = await call(stub, "POST", `${Y}/moves/${arrive.moveId}/completions`, { actualLocation: { kind: "SPOT", code: "WH1-YARD-01" }, deviationNote: "try" });
    expect(problemSlug(taken.json)).toBe("location-occupied");
    await call(stub, "POST", `${Y}/moves/${arrive.moveId}/completions`, {});
    const tid = drop.json.trailers[0].trailerId;
    await call(stub, "POST", `${Y}/trailers/${tid}/door-work-starts`);
    await call(stub, "POST", `${Y}/trailers/${tid}/door-work-completions`, { loadState: "EMPTY" });
    const open = (await call(stub, "GET", `${Y}/moves?siteId=WH1&state=REQUESTED&trailerId=${tid}`)).json.items;
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ reason: "FROM_DOOR", performer: "HOSTLER", from: { code: "WH1-DOCK-IN-01" } });
  });

  it("records a rejection and filters visits by state and plate", async () => {
    await call(stub, "POST", "/__stub/reset");
    const rej = await call(stub, "POST", `${Y}/visit-rejections`, { siteId: "WH1", carrier: "Acme", tractorPlate: "NOPE1", reason: "APPOINTMENT_REQUIRED" });
    expect(rej.status).toBe(201);
    expect(has(rej.json, REQUIRED.visit)).toBe(true);
    expect(rej.json).toMatchObject({ state: "REJECTED", rejectionReason: "APPOINTMENT_REQUIRED" });
    expect(problemSlug((await call(stub, "POST", `${Y}/visit-rejections`, { siteId: "WH1", carrier: "A", tractorPlate: "B", reason: "BAD" })).json)).toBe("validation");
    await checkIn({ tractorPlate: "OPEN1", purpose: "BOBTAIL" });
    expect((await call(stub, "GET", `${Y}/visits?siteId=WH1&state=REJECTED`)).json.items).toHaveLength(1);
    expect((await call(stub, "GET", `${Y}/visits?siteId=WH1&tractorPlate=OPEN1`)).json.items[0].state).toBe("CHECKED_IN");
  });

  it("rejects a seal mismatch at check-in when the policy says REJECT (and only then)", async () => {
    await call(stub, "POST", "/__stub/reset");
    const flagged = await checkIn({ tractorPlate: "S1", purpose: "LIVE_UNLOAD", appointmentId: "appt-stub-1", trailers: [trailerIn("SEAL-A", { sealNumber: "WRONG" })] });
    expect(flagged.json.visit.state).toBe("CHECKED_IN");
    await call(stub, "POST", "/__stub/reset");
    await call(stub, "POST", "/__stub/yard-policy", { sealMismatchAction: "REJECT" });
    const rejected = await checkIn({ tractorPlate: "S2", purpose: "LIVE_UNLOAD", appointmentId: "appt-stub-1", trailers: [trailerIn("SEAL-B", { sealNumber: "WRONG" })] });
    expect(rejected.status).toBe(201);
    expect(rejected.json).toMatchObject({ visit: { state: "REJECTED", rejectionReason: "SEAL_MISMATCH" }, trailers: [], moves: [] });
  });

  // yard-management ADR 0012: `minimumSealClass` of the site yard policy, I below S below H.
  it("a site with a minimum seal class refuses a weaker or unclassified seal, admits a sufficient one and never judges a trailer with no seal", async () => {
    await call(stub, "POST", "/__stub/reset");
    const sealed = (plate: string, unit: string, extra: object) => checkIn({ tractorPlate: plate, purpose: "DROP", trailers: [trailerIn(unit, extra)] });

    // No minimum (the default): a seal with no class is admitted as before, and the class is read back when stated.
    const before = await sealed("M0", "MIN-0", { sealNumber: "SL-0" });
    expect(before.status).toBe(201);
    expect(before.json.trailers[0].seal).toEqual({ number: "SL-0", state: "INTACT", class: null });
    expect((await sealed("M1", "MIN-1", { sealNumber: "SL-1", sealClass: "I" })).json.trailers[0].seal).toEqual({ number: "SL-1", state: "INTACT", class: "I" });

    expect((await call(stub, "POST", "/__stub/yard-policy", { minimumSealClass: "S" })).json).toMatchObject({ minimumSealClass: "S" });
    const visitsBefore = (await call(stub, "GET", `${Y}/visits?siteId=WH1`)).json.items.length;
    const trailersBefore = (await call(stub, "GET", `${Y}/trailers?siteId=WH1`)).json.items.length;
    for (const extra of [{ sealNumber: "SL-2" }, { sealNumber: "SL-2", sealClass: "I" }]) {
      const low = await sealed("M2", "MIN-2", extra);
      expect(low.status).toBe(409);
      expect(low.type).toContain("application/problem+json");
      expect(problemSlug(low.json)).toBe("seal-class-too-low");
    }
    // A refused check-in persists nothing.
    expect((await call(stub, "GET", `${Y}/visits?siteId=WH1`)).json.items).toHaveLength(visitsBefore);
    expect((await call(stub, "GET", `${Y}/trailers?siteId=WH1`)).json.items).toHaveLength(trailersBefore);

    const equal = await sealed("M2", "MIN-2", { sealNumber: "SL-2", sealClass: "S" });
    expect(equal.status).toBe(201);
    expect(equal.json.trailers[0].seal).toEqual({ number: "SL-2", state: "INTACT", class: "S" });
    expect((await sealed("M3", "MIN-3", { sealNumber: "SL-3", sealClass: "H" })).status).toBe(201);
    const noSeal = await sealed("M4", "MIN-4", {});
    expect(noSeal.status).toBe(201);
    expect(noSeal.json.trailers[0].seal).toEqual({ number: null, state: "NONE", class: null });
  });

  it("refuses an unknown seal class and a class with no seal number", async () => {
    await call(stub, "POST", "/__stub/reset");
    const slug = async (extra: object) => {
      const r = await checkIn({ tractorPlate: "X1", purpose: "DROP", trailers: [trailerIn("BAD-1", extra)] });
      return [r.status, problemSlug(r.json)];
    };
    expect(await slug({ sealNumber: "SL-9", sealClass: "X" })).toEqual([422, "invalid-seal-class"]);
    expect(await slug({ sealNumber: "SL-9", sealClass: "h" })).toEqual([422, "invalid-seal-class"]);
    expect(await slug({ sealClass: "H" })).toEqual([422, "validation"]);
    expect((await call(stub, "GET", `${Y}/visits?siteId=WH1`)).json.items).toHaveLength(0);
  });

  // yard-management ADR 0016: the site lever `suspendedCarrierAction` (NONE by default) and the carrier copy.
  it("a suspended carrier is admitted by default, flagged under FLAG, and under REJECT recorded as a REJECTED visit and answered 409", async () => {
    await call(stub, "POST", "/__stub/reset");
    const arrive = (plate: string, unit: string, extra: object = { carrierScac: "SUSP" }) => checkIn({ tractorPlate: plate, purpose: "DROP", trailers: [trailerIn(unit, { sealNumber: "SL-1" })], ...extra });
    const rejected = async () => (await call(stub, "GET", `${Y}/visits?siteId=WH1&state=REJECTED`)).json.items;

    const none = await arrive("C0", "SUS-0");
    expect(none.status).toBe(201);
    expect(none.json.visit).toMatchObject({ state: "CHECKED_IN", carrierFlag: null });

    await call(stub, "POST", "/__stub/yard-policy", { suspendedCarrierAction: "FLAG" });
    const flagged = await arrive("C1", "SUS-1");
    expect(flagged.status).toBe(201);
    expect(flagged.json.visit).toMatchObject({ state: "CHECKED_IN", carrierFlag: "SUSPENDED" });

    // REJECT, with a minimum seal class as well: the carrier rule comes first and the seal is not judged.
    await call(stub, "POST", "/__stub/yard-policy", { suspendedCarrierAction: "REJECT", minimumSealClass: "H" });
    const trailersBefore = (await call(stub, "GET", `${Y}/trailers?siteId=WH1`)).json.items.length;
    const turned = await arrive("C2", "SUS-2");
    expect(turned.status).toBe(409);
    expect(turned.type).toContain("application/problem+json");
    expect(problemSlug(turned.json)).toBe("carrier-suspended");
    expect(turned.json).toMatchObject({ status: 409, title: "The carrier is suspended", instance: `${Y}/visits` });
    expect(turned.json.detail).toMatch(/SCAC SUSP is suspended; visit visit-stub-\d+ is recorded as REJECTED/);
    const record = await rejected();
    expect(record).toHaveLength(1);
    expect(has(record[0], REQUIRED.visit)).toBe(true);
    expect(record[0]).toMatchObject({ state: "REJECTED", rejectionReason: "CARRIER_SUSPENDED", tractorPlate: "C2", carrierScac: "SUSP", trailersIn: [] });
    expect((await call(stub, "GET", `${Y}/trailers?siteId=WH1`)).json.items).toHaveLength(trailersBefore); // no trailer persisted

    // What the client must never cause: the same truck sent as a NEW request is a second turn-away on record.
    expect(problemSlug((await arrive("C2", "SUS-2")).json)).toBe("carrier-suspended");
    expect(await rejected()).toHaveLength(2);

    // The rule judges the SCAC the check-in declares: another carrier, or none, is not turned away by it.
    expect(problemSlug((await arrive("C3", "SUS-3", { carrierScac: "ACME" })).json)).toBe("seal-class-too-low");
    expect(problemSlug((await arrive("C4", "SUS-4", {})).json)).toBe("seal-class-too-low");
    expect(await rejected()).toHaveLength(2);

    // The checks that come before the carrier rule still refuse first, and record nothing.
    expect(problemSlug((await arrive("C1", "SUS-9")).json)).toBe("visit-already-open");
    expect(await rejected()).toHaveLength(2);
  });

  it("pages lists with limit and nextCursor", async () => {
    await call(stub, "POST", "/__stub/reset");
    await checkIn({ tractorPlate: "P1", purpose: "DROP", trailers: [trailerIn("PG-1"), trailerIn("PG-2")] });
    const one = await call(stub, "GET", `${Y}/trailers?siteId=WH1&limit=2`);
    expect(one.json.items).toHaveLength(2);
    expect(one.json.nextCursor).toBe("2");
    const two = await call(stub, "GET", `${Y}/trailers?siteId=WH1&limit=2&cursor=2`);
    expect(two.json.items).toHaveLength(1);
    expect(two.json.nextCursor).toBeUndefined();
  });

  it("answers unknown ids and routes with problem+json", async () => {
    for (const [method, path] of [["GET", `${Y}/visits/nope`], ["GET", `${Y}/trailers/nope`], ["GET", `${Y}/nothing`], ["POST", `${Y}/nothing`], ["POST", `${Y}/visits/nope/check-outs`], ["POST", `${Y}/moves/nope/completions`], ["POST", `${Y}/trailers/nope/door-work-starts`]] as const) {
      const r = await call(stub, method, path, method === "POST" ? {} : undefined);
      expect(r.status, `${method} ${path}`).toBe(404);
      expect(r.type).toContain("application/problem+json");
    }
    expect((await call(stub, "GET", `${Y}/moves?siteId=WH1`)).json.items[0]).toBeTruthy();
    expect(problemSlug((await call(stub, "POST", `${Y}/visits/nope/check-outs`, {})).json)).toBe("visit-not-found");
  });

  it("puts a move back in the queue when the lease lapses", async () => {
    const first = await call(shortLease, "POST", `${Y}/moves/claims`, { siteId: "WH1", hostlerRef: "host-1" });
    expect(first.status).toBe(201);
    await new Promise((r) => setTimeout(r, 450));
    const stolen = await call(shortLease, "POST", `${Y}/moves/claims`, { siteId: "WH1", hostlerRef: "host-2" });
    expect(stolen.json).toMatchObject({ moveId: first.json.moveId, hostlerRef: "host-2" });
    const late = await call(shortLease, "POST", `${Y}/moves/${first.json.moveId}/completions`, { hostlerRef: "host-1" });
    expect(problemSlug(late.json)).toBe("not-lease-holder");
  });
});

const E = "/api/equipment-management";
const F = "/api/fulfillment-execution";
const EQUIPMENT_REQUIRED = {
  unit: ["unit_id", "site", "unit_code", "type_code", "status", "version"],
  session: ["session_id", "unit_id", "site", "unit_code", "type_code", "associate_id", "capabilities", "status", "started_at", "version"],
  checklist: ["template_id", "version", "title", "items", "published_at"],
  inspection: ["inspection_id", "unit_id", "site", "template_id", "template_version", "associate_id", "answers", "result", "failed_item_codes", "advisory_item_codes", "recorded_at", "unit_code", "unit_status", "unit_version"],
};
const OK_ANSWERS = { horn: "OK", brakes: "NOT_APPLICABLE", mirror: "OK" };
const signOn = (code: string, associate: string, key?: string) => call(stub, "POST", `${E}/sites/WH1/equipment-units/${code}/sessions`, { associate_id: associate, station_id: "station-1" }, key);
const inspect = (code: string, body: object) => call(stub, "POST", `${E}/sites/WH1/equipment-units/${code}/inspections`, { associate_id: "worker-42", template_version: 1, ...body });

describe("stub-api: equipment-management", () => {
  it("serves the producer's reads: types, units by status, a unit, the checklist version", async () => {
    await call(stub, "POST", "/__stub/reset");
    const types = await call(stub, "GET", `${E}/equipment-types?limit=500`);
    expect(types.json.items.map((t: { code: string }) => t.code)).toEqual(["pallet-jack", "reach-truck"]);
    const ready = await call(stub, "GET", `${E}/sites/WH1/equipment-units?status=AVAILABLE&limit=500`);
    expect(ready.json.items.map((u: { unit_code: string }) => u.unit_code)).toEqual(["PJ-01", "PJ-02"]);
    expect(has(ready.json.items[0], EQUIPMENT_REQUIRED.unit)).toBe(true);
    const rt = await call(stub, "GET", `${E}/sites/WH1/equipment-units/RT-01`);
    expect(rt.json).toMatchObject({ status: "AWAITING_INSPECTION", type_code: "reach-truck" });
    expect((await call(stub, "GET", `${E}/sites/WH1/equipment-units/RT-99`)).json).toMatchObject({ status: "OUT_OF_SERVICE", out_of_service: { reason: "REPAIR" } });
    const list = await call(stub, "GET", `${E}/equipment-checklist-templates/pre-use/versions/1`);
    expect(has(list.json, EQUIPMENT_REQUIRED.checklist)).toBe(true);
    expect(list.json.items).toHaveLength(3);
    expect(problemSlug((await call(stub, "GET", `${E}/sites/WH1/equipment-units/NOPE`)).json)).toBe("not-found");
    expect(problemSlug((await call(stub, "GET", `${E}/sites/WH1/equipment-units?status=HAUNTED`)).json)).toBe("invalid-query");
    expect(problemSlug((await call(stub, "GET", `${E}/nothing`)).json)).toBe("not-found");
  });

  it("signs an associate on, replays the stored answer for a repeated key, and answers the producer's refusals", async () => {
    await call(stub, "POST", "/__stub/reset");
    const first = await signOn("PJ-01", "worker-42", "key-so-1");
    expect(first.status).toBe(201);
    expect(has(first.json, EQUIPMENT_REQUIRED.session)).toBe(true);
    expect(first.json).toMatchObject({ unit_code: "PJ-01", status: "ACTIVE", station_id: "station-1", capabilities: expect.arrayContaining(["access:FLOOR", "equip:pallet-jack"]) });
    const replay = await signOn("PJ-01", "worker-42", "key-so-1");
    expect(replay.headers.get("idempotency-replayed")).toBe("true");
    expect(replay.json.session_id).toBe(first.json.session_id);
    // The same associate on the same unit under another key: the session that exists, nothing written.
    const again = await signOn("PJ-01", "worker-42");
    expect(again.status).toBe(200);
    expect(again.json.session_id).toBe(first.json.session_id);

    expect(problemSlug((await signOn("PJ-01", "worker-43")).json)).toBe("unit-in-use");
    expect(problemSlug((await signOn("PJ-02", "worker-42")).json)).toBe("associate-already-signed-on");
    expect(problemSlug((await signOn("CH-01", "worker-43")).json)).toBe("unit-not-available");
    expect(problemSlug((await signOn("RT-99", "worker-43")).json)).toBe("unit-out-of-service");
    expect(problemSlug((await signOn("RT-01", "worker-43")).json)).toBe("inspection-required");
    expect(problemSlug((await signOn("NOPE", "worker-43")).json)).toBe("not-found");
    expect((await call(stub, "POST", `${E}/sites/WH1/equipment-units/PJ-02/sessions`, { associate_id: "" })).status).toBe(422);
    expect((await call(stub, "POST", `${E}/sites/WH1/equipment-units/PJ-02/sessions`, { associate_id: "w", extra: 1 })).status).toBe(400);

    const mine = await call(stub, "GET", `${E}/sites/WH1/equipment-sessions?associate_id=worker-42&status=ACTIVE&limit=500`);
    expect(mine.json.items).toHaveLength(1);
    expect((await call(stub, "GET", `${E}/equipment-sessions/${first.json.session_id}`)).json.status).toBe("ACTIVE");
  });

  it("runs the pre-use check: a pass opens the unit for a sign-on, a fail takes it out of service, a bad answer is refused", async () => {
    await call(stub, "POST", "/__stub/reset");
    expect(problemSlug((await inspect("RT-01", { template_version: 2, answers: OK_ANSWERS })).json)).toBe("template-version-stale");
    expect(problemSlug((await inspect("RT-01", { answers: { horn: "OK" } })).json)).toBe("required-item-unanswered");
    expect(problemSlug((await inspect("RT-01", { answers: { ...OK_ANSWERS, wheel: "OK" } })).json)).toBe("unknown-item");
    expect(problemSlug((await inspect("RT-01", { answers: { ...OK_ANSWERS, horn: "NOT_APPLICABLE" } })).json)).toBe("not-applicable-not-allowed");
    expect(problemSlug((await inspect("RT-01", { answers: { ...OK_ANSWERS, horn: "FINE" } })).json)).toBe("invalid-answer");
    expect(problemSlug((await inspect("PJ-01", { answers: OK_ANSWERS })).json)).toBe("inspection-not-required");

    const pass = await inspect("RT-01", { answers: OK_ANSWERS });
    expect(pass.status).toBe(201);
    expect(has(pass.json, EQUIPMENT_REQUIRED.inspection)).toBe(true);
    expect(pass.json).toMatchObject({ result: "PASS", failed_item_codes: [], unit_status: "AVAILABLE" });
    expect(pass.json.valid_until).toBeTruthy();
    const on = await signOn("RT-01", "worker-42");
    expect(on.status).toBe(201);
    expect(on.json.capabilities).toContain("access:LIFT_HIGH");

    await call(stub, "POST", "/__stub/reset");
    const fail = await inspect("RT-01", { answers: { ...OK_ANSWERS, horn: "DEFECT", mirror: "DEFECT" } });
    expect(fail.status).toBe(201);
    expect(fail.json).toMatchObject({ result: "FAIL", failed_item_codes: ["horn"], advisory_item_codes: ["mirror"], unit_status: "OUT_OF_SERVICE" });
    expect((await call(stub, "GET", `${E}/sites/WH1/equipment-units/RT-01`)).json).toMatchObject({ status: "OUT_OF_SERVICE", out_of_service: { reason: "FAILED_INSPECTION" } });
    expect(problemSlug((await inspect("RT-01", { answers: OK_ANSWERS })).json)).toBe("unit-out-of-service");
  });

  it("signs off by session id (an ended session is answered as stored, never 409) and ends a session with a defect report", async () => {
    await call(stub, "POST", "/__stub/reset");
    const s = (await signOn("PJ-01", "worker-42")).json;
    const off = await call(stub, "POST", `${E}/equipment-sessions/${s.session_id}/sign-offs`);
    expect(off.status).toBe(200);
    expect(off.json).toMatchObject({ status: "ENDED", ended_reason: "OPERATOR" });
    expect((await call(stub, "GET", `${E}/sites/WH1/equipment-units/PJ-01`)).json.status).toBe("AVAILABLE");
    const again = await call(stub, "POST", `${E}/equipment-sessions/${s.session_id}/sign-offs`, { reason_code: "SUPERVISOR" });
    expect(again.status).toBe(200);
    expect(again.json.ended_reason).toBe("OPERATOR");
    expect(problemSlug((await call(stub, "POST", `${E}/equipment-sessions/nope/sign-offs`)).json)).toBe("not-found");
    expect(problemSlug((await call(stub, "POST", `${E}/equipment-sessions/${s.session_id}/sign-offs`, { reason_code: "SESSION_EXPIRED" })).json)).toBe("invalid-reason-code");

    expect(problemSlug((await call(stub, "POST", `${E}/sites/WH1/equipment-units/PJ-01/defect-reports`)).json)).toBe("illegal-transition");
    const t = (await signOn("PJ-01", "worker-42")).json;
    const report = await call(stub, "POST", `${E}/sites/WH1/equipment-units/PJ-01/defect-reports`);
    expect(report.json).toMatchObject({ status: "OUT_OF_SERVICE", out_of_service: { reason: "DEFECT_REPORTED" } });
    expect((await call(stub, "GET", `${E}/equipment-sessions/${t.session_id}`)).json).toMatchObject({ status: "ENDED", ended_reason: "UNIT_OUT_OF_SERVICE" });
  });

  it("refuses a claim for a task that needs equipment until the occupant's sign-on grants it, and puts the task back when the sign-on ends", async () => {
    await call(stub, "POST", "/__stub/reset");
    await call(stub, "POST", `${F}/stations`, { stationId: "station-1", capabilities: ["pick"], locationCode: "WH1-STOR-AMB-A07-01-01-A" });
    await call(stub, "POST", `${F}/stations/station-1/check-ins`, { occupantId: "worker-42" });
    await call(stub, "POST", "/__stub/tasks", { id: "t-lift", type: "RELOCATE", cpt: "2026-01-01T10:00:00Z", requiredCapabilities: [], needsEquipment: ["access:LIFT_HIGH"] });
    const refused = await call(stub, "POST", `${F}/stations/station-1/task-claims`, { taskType: "RELOCATE" });
    expect(refused.status).toBe(409);
    expect(problemSlug(refused.json)).toBe("equipment-required");
    expect(refused.json.detail).toContain("access:LIFT_HIGH");

    // A pallet jack does not grant it; a reach truck does.
    await signOn("PJ-01", "worker-42");
    expect(problemSlug((await call(stub, "POST", `${F}/stations/station-1/task-claims`, { taskType: "RELOCATE" })).json)).toBe("equipment-required");
    await call(stub, "POST", "/__stub/equipment-unit", { unit: "PJ-01", status: "AVAILABLE" });
    await inspect("RT-01", { answers: OK_ANSWERS });
    const on = (await signOn("RT-01", "worker-42")).json;
    const claimed = await call(stub, "POST", `${F}/stations/station-1/task-claims`, { taskType: "RELOCATE" });
    expect(claimed.status).toBe(200);
    expect(claimed.json.id).toBe("t-lift");
    expect("needsEquipment" in claimed.json).toBe(false);

    // The unit goes out of service: its session ends, the task goes back to the pool, and the next renewal says so.
    await call(stub, "POST", "/__stub/equipment-unit", { unit: "RT-01", status: "OUT_OF_SERVICE", reason: "DAMAGE" });
    expect((await call(stub, "GET", `${E}/equipment-sessions/${on.session_id}`)).json).toMatchObject({ status: "ENDED", ended_reason: "UNIT_OUT_OF_SERVICE" });
    const renew = await call(stub, "POST", `${F}/tasks/t-lift/lease-renewals`, { stationId: "station-1" });
    expect(renew.status).toBe(409);
    expect(problemSlug(renew.json)).toBe("task-not-claimed");
    expect((await call(stub, "POST", "/__stub/equipment-unit", { unit: "NOPE", status: "AVAILABLE" })).status).toBe(400);
  });
});

describe("stub-api: short picks and counts", () => {
  let stub: Stub;
  beforeAll(async () => (stub = await start(300_000)));
  afterAll(() => stub.proc.kill());

  it("needs the bin and SKU of a task with no pick plan, then ends it", async () => {
    const F = "/api/fulfillment-execution";
    await call(stub, "POST", `${F}/stations`, { stationId: "s-short", capabilities: ["pick"] });
    await call(stub, "POST", `${F}/stations/s-short/check-ins`, { occupantId: "worker-1" });
    const task = (await call(stub, "POST", `${F}/stations/s-short/task-claims`, { taskType: "PICK" })).json as { id: string };
    const path = `${F}/tasks/${task.id}/pick-shortages`;
    const report = { stationId: "s-short", reason: "NOT_FOUND", pickedQuantity: 0 };
    const refused = await call(stub, "POST", path, report);
    expect(refused.status).toBe(422);
    expect(problemSlug(refused.json as { type: string })).toBe("pick-shortage-bin-required");
    expect((await call(stub, "POST", path, { ...report, binId: "A-1", sku: "SKU-1" })).status).toBe(204);
    expect((await call(stub, "POST", path, { ...report, binId: "A-1", sku: "SKU-1" })).status).toBe(409);
  });

  it("lists the open count tasks of a site and completes one with the bin's cycle count", async () => {
    const I = "/api/inventory-storage";
    const list = async () => ((await call(stub, "GET", `${I}/count-tasks?siteId=WH1&state=OPEN&limit=500`)).json as { items: { binId: string }[] }).items;
    const [task] = await list();
    expect((await call(stub, "POST", `${I}/bins/NOPE/cycle-counts`, { countedQuantity: 1 })).status).toBe(404);
    const counted = await call(stub, "POST", `${I}/bins/${task?.binId}/cycle-counts`, { countedQuantity: 9 });
    expect(counted.json).toMatchObject({ discrepancy: false });
    expect(await list()).toEqual([]);
  });
});
