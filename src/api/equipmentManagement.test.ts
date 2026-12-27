import { describe, expect, it } from "vitest";
import { CommandRunner } from "../lib/commands";
import { Connectivity } from "../lib/connectivity";
import { Outbox } from "../lib/outbox";
import { MemoryStore } from "../lib/storage";
import { createFetchStub, jsonResponse } from "../test/fetchStub";
import { EB, SITE, checklist, eqProblem, inspection, page, palletJack, session, unit, unitUrl } from "../test/equipmentFixtures";
import { equipmentManagementApi, equipmentReads, type EquipmentManagementApi } from "./equipmentManagement";

function runnerOn(store: MemoryStore, fetchStub: unknown, prefix: string, online = true) {
  let n = 0;
  return new CommandRunner({
    outbox: new Outbox(store),
    connectivity: new Connectivity(online),
    fetchFn: () => fetchStub as unknown as typeof fetch,
    newKey: () => `${prefix}-${++n}`,
    retryIntervalMs: 3_600_000,
  });
}

const SID = "0194f3c2-7b1a-7c3e-aa5d-000000000001";
const ANSWERS = { horn: "OK", brakes: "NOT_APPLICABLE", mirror: "OK" } as const;

/** Every equipment command: how to issue it, where it goes, what it answers, and whether it is queued when nothing answers. */
const COMMANDS: { name: string; key: string; call: (a: EquipmentManagementApi) => Promise<unknown>; answer: unknown; body: unknown; persisted: boolean }[] = [
  {
    name: "sign on",
    key: `POST ${unitUrl("RT-01")}/sessions`,
    call: (a) => a.signOn(SITE, "RT-01", "worker-42", "station-1"),
    answer: session(),
    body: { associate_id: "worker-42", station_id: "station-1" },
    persisted: false,
  },
  {
    name: "submit the pre-use inspection",
    key: `POST ${unitUrl("RT-01")}/inspections`,
    call: (a) => a.submitInspection(SITE, "RT-01", { associate_id: "worker-42", template_version: 1, answers: { ...ANSWERS } }),
    answer: inspection(),
    body: { associate_id: "worker-42", template_version: 1, answers: ANSWERS },
    persisted: false,
  },
  {
    name: "sign off",
    key: `POST ${EB}/equipment-sessions/${SID}/sign-offs`,
    call: (a) => a.signOff(SID, "RT-01"),
    answer: session({ status: "ENDED", ended_reason: "OPERATOR" }),
    body: undefined,
    persisted: true,
  },
  {
    name: "report a defect",
    key: `POST ${unitUrl("RT-01")}/defect-reports`,
    call: (a) => a.reportDefect(SITE, "RT-01", SID),
    answer: unit({ unit_code: "RT-01", status: "OUT_OF_SERVICE", out_of_service: { reason: "DEFECT_REPORTED", since: "2026-12-20T12:00:00Z" } }),
    body: undefined,
    persisted: true,
  },
];

describe.each(COMMANDS)("equipment command: $name", ({ key, call, answer, body, persisted }) => {
  it("goes to same-origin /api/equipment-management with an Idempotency-Key and the documented body", async () => {
    const store = new MemoryStore();
    const stub = createFetchStub().on(key, jsonResponse(200, answer));
    expect(await call(equipmentManagementApi(runnerOn(store, stub, "k")))).toMatchObject({ state: "done" });
    const [sent] = stub.calls;
    expect(sent?.url.startsWith(`${EB}/`)).toBe(true);
    expect(sent?.headers["idempotency-key"]).toBe("k-1");
    expect(sent?.body).toEqual(body);
    expect(new Outbox(store).list()).toHaveLength(0);
  });

  if (persisted) {
    it("reuses the key on a second tap while nothing was answered, and across a reload", async () => {
      const store = new MemoryStore();
      const stub = createFetchStub().on(key, "network-error");
      expect(await call(equipmentManagementApi(runnerOn(store, stub, "a")))).toMatchObject({ state: "queued", key: "a-1" });

      // The operator taps again: same key, one outbox entry.
      expect(await call(equipmentManagementApi(runnerOn(store, stub, "b")))).toMatchObject({ state: "queued", key: "a-1" });
      expect(new Outbox(store).list()).toHaveLength(1);

      // The page reloads: a brand new runner finds the entry and replays it with its original key.
      stub.on(key, jsonResponse(200, answer));
      await runnerOn(store, stub, "c").flush();
      const keys = stub.callsTo(key).map((c) => c.headers["idempotency-key"]);
      expect(keys.length).toBeGreaterThanOrEqual(3);
      expect(keys.every((k) => k === "a-1")).toBe(true);
      expect(new Outbox(store).list()).toHaveLength(0);
    });

    it("a new action after a definitive answer gets a new key", async () => {
      const store = new MemoryStore();
      const stub = createFetchStub().on(key, jsonResponse(200, answer));
      const runner = runnerOn(store, stub, "n");
      await call(equipmentManagementApi(runner));
      await call(equipmentManagementApi(runner));
      expect(stub.callsTo(key).map((c) => c.headers["idempotency-key"])).toEqual(["n-1", "n-2"]);
    });
  } else {
    it("is never queued and never stored: offline gives unsent, a lost answer gives unsent, and nothing is left in the outbox", async () => {
      const store = new MemoryStore();
      const stub = createFetchStub().on(key, "network-error");
      expect(await call(equipmentManagementApi(runnerOn(store, stub, "o", false)))).toMatchObject({ state: "unsent", reason: "offline" });
      expect(stub.calls).toHaveLength(0);
      expect(await call(equipmentManagementApi(runnerOn(store, stub, "p")))).toMatchObject({ state: "unsent", reason: "unreachable" });
      expect(new Outbox(store).list()).toHaveLength(0);
    });

    it("mints a fresh random key per submission, never one derived from the person, the unit or the station", async () => {
      const store = new MemoryStore();
      const stub = createFetchStub().on(key, jsonResponse(200, answer));
      const runner = new CommandRunner({ outbox: new Outbox(store), connectivity: new Connectivity(true), fetchFn: () => stub as unknown as typeof fetch });
      await call(equipmentManagementApi(runner));
      await call(equipmentManagementApi(runner));
      const keys = stub.callsTo(key).map((c) => c.headers["idempotency-key"] ?? "");
      expect(new Set(keys).size).toBe(2);
      for (const k of keys) expect(k).not.toMatch(/worker-42|RT-01|station-1/);
    });
  }
});

describe("equipment commands: addressing", () => {
  it("sign-off is addressed by the session and the defect report by the unit, each with its own dedupeId", async () => {
    const store = new MemoryStore();
    const stub = createFetchStub().on(`POST ${EB}/equipment-sessions/${SID}/sign-offs`, "network-error").on(`POST ${unitUrl("RT-01")}/defect-reports`, "network-error");
    const api = equipmentManagementApi(runnerOn(store, stub, "d"));
    await api.signOff(SID, "RT-01");
    await api.reportDefect(SITE, "RT-01", SID);
    expect(new Outbox(store).list().map((e) => e.dedupeId)).toEqual([`equipment-sign-off:${SID}`, `equipment-defect:${SITE}:RT-01`]);
  });

  it("keeps what a settled notice needs: the kind and the unit, and the session only when the screen knew it", async () => {
    const store = new MemoryStore();
    const stub = createFetchStub().on(`POST ${EB}/equipment-sessions/${SID}/sign-offs`, "network-error").on(`POST ${unitUrl("RT-01")}/defect-reports`, "network-error").on(`POST ${unitUrl("RT-02")}/defect-reports`, "network-error");
    const api = equipmentManagementApi(runnerOn(store, stub, "m"));
    await api.signOff(SID, "RT-01");
    await api.reportDefect(SITE, "RT-01", SID);
    await api.reportDefect(SITE, "RT-02");
    expect(new Outbox(store).list().map((e) => [e.kind, e.meta])).toEqual([
      ["equipment-sign-off", { sessionId: SID, unitCode: "RT-01" }],
      ["equipment-defect", { site: SITE, unitCode: "RT-01", sessionId: SID }],
      ["equipment-defect", { site: SITE, unitCode: "RT-02" }],
    ]);
  });

  it("a sign-off of another session is another action with another key", async () => {
    const store = new MemoryStore();
    const stub = createFetchStub().on(`POST ${EB}/equipment-sessions/${SID}/sign-offs`, "network-error").on(`POST ${EB}/equipment-sessions/other/sign-offs`, "network-error");
    const api = equipmentManagementApi(runnerOn(store, stub, "e"));
    await api.signOff(SID, "RT-01");
    await api.signOff("other", "RT-01");
    expect(new Outbox(store).list().map((e) => e.key)).toEqual(["e-1", "e-2"]);
  });

  it("encodes a site and a unit code that carry characters of a path", async () => {
    const stub = createFetchStub().on(`POST ${EB}/sites/WH%201/equipment-units/A%2FB/sessions`, jsonResponse(201, session()));
    const api = equipmentManagementApi(runnerOn(new MemoryStore(), stub, "x"));
    expect(await api.signOn("WH 1", "A/B", "w")).toMatchObject({ state: "done" });
    expect(stub.calls[0]?.body).toEqual({ associate_id: "w" });
  });

  it("a refused command is a problem with the producer's slug, and is not kept", async () => {
    const store = new MemoryStore();
    const stub = createFetchStub().on(`POST ${unitUrl("RT-01")}/sessions`, eqProblem(409, "unit-in-use"));
    const outcome = await equipmentManagementApi(runnerOn(store, stub, "z")).signOn(SITE, "RT-01", "w");
    expect(outcome).toMatchObject({ state: "problem", status: 409 });
    expect(new Outbox(store).list()).toHaveLength(0);
  });
});

describe("equipment reads", () => {
  it("read a unit, a type, a checklist version and a session", async () => {
    const stub = createFetchStub()
      .on(`GET ${unitUrl("PJ-01")}`, jsonResponse(200, unit()))
      .on(`GET ${EB}/equipment-types/pallet-jack`, jsonResponse(200, palletJack))
      .on(`GET ${EB}/equipment-checklist-templates/pre-use/versions/1`, jsonResponse(200, checklist))
      .on(`GET ${EB}/equipment-sessions/${SID}`, jsonResponse(200, session()));
    const f = stub as unknown as typeof fetch;
    expect(await equipmentReads.getUnit(SITE, "PJ-01", f)).toMatchObject({ state: "done", data: { unit_code: "PJ-01" } });
    expect(await equipmentReads.getType("pallet-jack", f)).toMatchObject({ state: "done", data: { name: "Pallet jack" } });
    expect(await equipmentReads.getChecklist("pre-use", 1, f)).toMatchObject({ state: "done", data: { title: "Pre-use check" } });
    expect(await equipmentReads.getSession(SID, f)).toMatchObject({ state: "done", data: { status: "ACTIVE" } });
  });

  it("list the units of a site by status and the types, following the cursor; and the associate's active sessions", async () => {
    const stub = createFetchStub()
      .on(`GET ${EB}/sites/WH1/equipment-units?status=AVAILABLE&limit=500`, jsonResponse(200, { items: [unit()] }))
      .on(`GET ${EB}/equipment-types?limit=500`, jsonResponse(200, { items: [palletJack], nextCursor: "c/1" }))
      .on(`GET ${EB}/equipment-types?limit=500&cursor=c%2F1`, jsonResponse(200, { items: [] }))
      .on(`GET ${EB}/sites/WH1/equipment-sessions?associate_id=worker-42&status=ACTIVE&limit=500`, page([session()]));
    const f = stub as unknown as typeof fetch;
    expect(await equipmentReads.listUnits(SITE, { status: "AVAILABLE" }, f)).toMatchObject({ state: "done", data: [{ unit_code: "PJ-01" }] });
    expect(await equipmentReads.listTypes(f)).toMatchObject({ state: "done", data: [{ code: "pallet-jack" }] });
    expect(await equipmentReads.activeSessions(SITE, "worker-42", f)).toMatchObject({ state: "done", data: [{ session_id: SID }] });
  });

  it("report a problem and an unreachable server without throwing", async () => {
    const stub = createFetchStub().on(`GET ${unitUrl("NOPE")}`, eqProblem(404, "not-found"));
    expect(await equipmentReads.getUnit(SITE, "NOPE", stub as unknown as typeof fetch)).toMatchObject({ state: "problem" });
    stub.failNext();
    expect(await equipmentReads.getUnit(SITE, "PJ-01", stub as unknown as typeof fetch)).toEqual({ state: "unreachable" });
  });
});
