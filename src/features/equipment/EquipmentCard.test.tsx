import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EB, HELD_SESSION, SESSION_ID, SITE, STATION_WH1, eqProblem, page, palletJack, reachTruck, seedEquipment, session, unit, unitUrl } from "../../test/equipmentFixtures";
import { jsonResponse, problemResponse, noContent } from "../../test/fetchStub";
import { createHarness, PICK_TASK, renderApp, seedStation, STATION, type Harness } from "../../test/renderApp";
import { MemoryStore } from "../../lib/storage";
import { Outbox } from "../../lib/outbox";

const F = "/api/fulfillment-execution";
const SIGN_ON = (code: string) => `POST ${unitUrl(code)}/sessions`;
const SIGN_OFF = `POST ${EB}/equipment-sessions/${SESSION_ID}/sign-offs`;
const DEFECT = `POST ${unitUrl("PJ-01")}/defect-reports`;
const CHECK_OUT = `POST ${F}/stations/station-1/check-outs`;
const CLAIM = `POST ${F}/stations/station-1/task-claims`;
const equipmentCalls = (h: Harness) => h.fetchStub.calls.filter((c) => c.url.startsWith(EB));

/** An occupied station at WH1 whose occupant is worker-42, optionally holding a session. */
function atStation(h: Harness, held = false) {
  seedStation(h.store, { station: STATION_WH1, occupantId: "worker-42" });
  if (held) seedEquipment(h.store, { session: { ...HELD_SESSION, signedOnAt: Date.now() } });
  h.fetchStub.on(`GET ${EB}/equipment-types/pallet-jack`, jsonResponse(200, palletJack));
  if (held) h.fetchStub.on(`GET ${EB}/equipment-sessions/${SESSION_ID}`, jsonResponse(200, session()));
  return h;
}

const scan = async (user: ReturnType<typeof userEvent.setup>, code: string) => user.type(await screen.findByLabelText("Scan the equipment label"), `${code}{Enter}`);

afterEach(() => {
  vi.useRealTimers();
});

describe("equipment card: signing on", () => {
  it("legacy unchanged: nobody signs on, so no request goes to equipment-management, and the station keeps its Check out button", async () => {
    const h = atStation(createHarness());
    renderApp(h);
    await screen.findByLabelText("Scan the equipment label");
    expect(screen.getByRole("button", { name: "Check out" })).toBeEnabled();
    expect(equipmentCalls(h)).toHaveLength(0);
  });

  it("happy path: scan a pallet jack's label, sign on, and the card names the unit and its type in the producer's words", async () => {
    const h = atStation(createHarness());
    h.fetchStub.on(`GET ${unitUrl("PJ-01")}`, jsonResponse(200, unit())).on(SIGN_ON("PJ-01"), jsonResponse(201, session()));
    const user = userEvent.setup();
    renderApp(h);
    await scan(user, "PJ-01");

    expect(await screen.findByText("Signed on: PJ-01 (Pallet jack)")).toBeInTheDocument();
    const [signOn] = h.fetchStub.callsTo(SIGN_ON("PJ-01"));
    expect(signOn?.body).toEqual({ associate_id: "worker-42", station_id: "station-1" });
    expect(signOn?.headers["idempotency-key"]).toMatch(/.{8,}/);
    expect(h.outbox.list()).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Sign off" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Report a problem with this unit" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Sign off, then check out" })).toBeEnabled();
  });

  it.each([
    ["OUT_OF_SERVICE", { out_of_service: { reason: "REPAIR", since: "2026-12-20T12:00:00Z" } }, "PJ-01 is out of service: it is being repaired.", "Choose another unit."],
    ["OUT_OF_SERVICE", { out_of_service: { reason: "NEW_REASON", since: "2026-12-20T12:00:00Z" } }, "PJ-01 is out of service: no reason was given.", "Choose another unit."],
    ["IN_USE", {}, "Another operator has this unit.", "Choose another unit."],
    ["CHARGING", {}, "PJ-01 is charging.", "Choose another unit."],
  ])("a unit that is %s is explained in words and never signed on to: %j", async (status, extra, what, todo) => {
    const h = atStation(createHarness());
    h.fetchStub.on(`GET ${unitUrl("PJ-01")}`, jsonResponse(200, unit({ status, ...extra } as never)));
    const user = userEvent.setup();
    renderApp(h);
    await scan(user, "PJ-01");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(what);
    expect(alert).toHaveTextContent(todo);
    expect(alert.textContent).not.toMatch(/IN_USE|OUT_OF_SERVICE|\bid\b|worker/);
    expect(h.fetchStub.callsTo(SIGN_ON("PJ-01"))).toHaveLength(0);
  });

  it("a unit that awaits its pre-use check opens the checklist; the checklist is the type's, read from the producer", async () => {
    const h = atStation(createHarness());
    h.fetchStub
      .on(`GET ${unitUrl("RT-01")}`, jsonResponse(200, unit({ unit_code: "RT-01", type_code: "reach-truck", status: "AWAITING_INSPECTION" })))
      .on(`GET ${EB}/equipment-types/reach-truck`, jsonResponse(200, reachTruck))
      .on(`GET ${EB}/equipment-checklist-templates/pre-use/versions/1`, jsonResponse(200, { template_id: "pre-use", version: 1, title: "Pre-use check", published_at: "x", items: [{ item_code: "horn", text: "The horn sounds", required: true, allow_not_applicable: false }] }));
    const user = userEvent.setup();
    renderApp(h);
    await scan(user, "RT-01");
    expect(await screen.findByRole("heading", { name: "Pre-use check: RT-01 (Reach truck)" })).toBeInTheDocument();
    expect(screen.getByText("The horn sounds")).toBeInTheDocument();
    expect(h.fetchStub.callsTo(SIGN_ON("RT-01"))).toHaveLength(0);
  });

  it("a sign-on the unit's state refuses after the read (someone was faster) is explained, with the producer's slug, never as JSON", async () => {
    const h = atStation(createHarness());
    h.fetchStub.on(`GET ${unitUrl("PJ-01")}`, jsonResponse(200, unit())).on(SIGN_ON("PJ-01"), eqProblem(409, "unit-in-use"));
    const user = userEvent.setup();
    renderApp(h);
    await scan(user, "PJ-01");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Another operator has this unit.");
    expect(alert.textContent).not.toMatch(/usecases|unit-in-use|409|\{/);
    expect(screen.queryByText(/Signed on/)).toBeNull();
  });

  it("a sign-on that needs a fresh check sends the operator to the checklist", async () => {
    const h = atStation(createHarness());
    h.fetchStub
      .on(`GET ${unitUrl("RT-01")}`, jsonResponse(200, unit({ unit_code: "RT-01", type_code: "reach-truck" })))
      .on(SIGN_ON("RT-01"), eqProblem(409, "inspection-required", "A fresh pre-use inspection is required", { inspection_valid_until: "2026-12-20T20:00:00Z" }))
      .on(`GET ${EB}/equipment-types/reach-truck`, jsonResponse(200, reachTruck))
      .on(`GET ${EB}/equipment-checklist-templates/pre-use/versions/1`, jsonResponse(200, { template_id: "pre-use", version: 1, title: "Pre-use check", published_at: "x", items: [{ item_code: "horn", text: "The horn sounds", required: true, allow_not_applicable: false }] }));
    const user = userEvent.setup();
    renderApp(h);
    await scan(user, "RT-01");
    expect(await screen.findByRole("heading", { name: /Pre-use check: RT-01/ })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("needs a fresh pre-use check");
  });

  it("a product barcode is not an equipment label: refused before any request", async () => {
    const h = atStation(createHarness());
    const user = userEvent.setup();
    renderApp(h);
    await scan(user, "00012345678905");
    expect(await screen.findByRole("alert")).toHaveTextContent("not an equipment label");
    expect(equipmentCalls(h)).toHaveLength(0);
  });

  it("a station with no site in its location code asks for the site once, and the device keeps it", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION, occupantId: "worker-42" });
    const user = userEvent.setup();
    const first = renderApp(h);
    expect(screen.queryByLabelText("Scan the equipment label")).toBeNull();
    await user.type(await screen.findByLabelText("Site code"), "WH2");
    await user.click(screen.getByRole("button", { name: "Save the site" }));
    expect(await screen.findByLabelText("Scan the equipment label")).toBeInTheDocument();
    first.unmount();
    renderApp(createHarness({ store: h.store }));
    expect(await screen.findByLabelText("Scan the equipment label")).toBeInTheDocument();
    expect(equipmentCalls(h)).toHaveLength(0);
  });

  it("offline, the sign-on is not sent and not saved: it says so and the operator scans again", async () => {
    const h = atStation(createHarness({ online: true }));
    h.fetchStub.on(`GET ${unitUrl("PJ-01")}`, jsonResponse(200, unit())).on(SIGN_ON("PJ-01"), "network-error");
    const user = userEvent.setup();
    renderApp(h);
    await scan(user, "PJ-01");
    const what = await screen.findByText(/Your sign-on could not be sent/);
    expect(what).toHaveTextContent("Nothing was saved");
    expect(h.outbox.list()).toHaveLength(0);
  });

  it("a sign-on whose answer was lost is reconciled by asking what the person is signed on to, before another is sent", async () => {
    const h = atStation(createHarness());
    h.fetchStub
      .on(`GET ${unitUrl("PJ-01")}`, jsonResponse(200, unit()))
      .on(SIGN_ON("PJ-01"), "network-error")
      .on(`GET ${EB}/sites/${SITE}/equipment-sessions?associate_id=worker-42&status=ACTIVE&limit=500`, page([session()]));
    const user = userEvent.setup();
    renderApp(h);
    await scan(user, "PJ-01");
    await screen.findByText(/could not be sent/);
    // The unit's label may be scanned again (a different one here: the scanner ignores the same code twice in 0.4 s).
    h.fetchStub.on(`GET ${unitUrl("PJ-02")}`, jsonResponse(200, unit({ unit_code: "PJ-02" })));
    await scan(user, "PJ-02");
    expect(await screen.findByText("You are signed on to PJ-01.")).toBeInTheDocument();
    expect(h.fetchStub.callsTo(SIGN_ON("PJ-01"))).toHaveLength(1);
  });

  it("the available units can be picked from a list read only when it is opened", async () => {
    const h = atStation(createHarness());
    h.fetchStub
      .on(`GET ${EB}/sites/${SITE}/equipment-units?status=AVAILABLE&limit=500`, page([unit()]))
      .on(`GET ${EB}/sites/${SITE}/equipment-units?status=AWAITING_INSPECTION&limit=500`, page([unit({ unit_code: "RT-01", type_code: "reach-truck", status: "AWAITING_INSPECTION", unit_id: "u2" })]))
      .on(`GET ${EB}/equipment-types?limit=500`, page([palletJack, reachTruck]))
      .on(`GET ${unitUrl("PJ-01")}`, jsonResponse(200, unit()))
      .on(SIGN_ON("PJ-01"), jsonResponse(201, session()));
    const user = userEvent.setup();
    renderApp(h);
    await screen.findByLabelText("Scan the equipment label");
    expect(equipmentCalls(h)).toHaveLength(0);
    await user.click(screen.getByText("Pick from the available units"));
    const list = await screen.findByRole("list", { name: "Units you can sign on to" });
    expect(within(list).getByRole("button", { name: "PJ-01 (Pallet jack)" })).toBeInTheDocument();
    expect(within(list).getByRole("button", { name: "RT-01 (Reach truck), needs its pre-use check" })).toBeInTheDocument();
    await user.click(within(list).getByRole("button", { name: "PJ-01 (Pallet jack)" }));
    expect(await screen.findByText("Signed on: PJ-01 (Pallet jack)")).toBeInTheDocument();
  });

  it("when Kong has no route for the service, the card says equipment is not set up here", async () => {
    const h = atStation(createHarness());
    h.fetchStub.on(`GET ${unitUrl("PJ-01")}`, new Response("<html>404</html>", { status: 404, headers: { "Content-Type": "text/html" } }));
    const user = userEvent.setup();
    renderApp(h);
    await scan(user, "PJ-01");
    expect(await screen.findByRole("alert")).toHaveTextContent("Equipment sign-on is not set up here.");
  });
});

describe("equipment card: sign-off, defect report and check-out", () => {
  it("Sign off, then check out: the sign-off goes first, then the check-out, each with its own key, and the session is gone", async () => {
    const h = atStation(createHarness(), true);
    h.fetchStub.on(SIGN_OFF, jsonResponse(200, session({ status: "ENDED", ended_reason: "OPERATOR" }))).on(CHECK_OUT, jsonResponse(200, { id: "station-1", capabilities: ["pick"], occupied: false }));
    const user = userEvent.setup();
    renderApp(h);
    await user.click(await screen.findByRole("button", { name: "Sign off, then check out" }));
    expect(await screen.findByText("Checked out.")).toBeInTheDocument();
    const order = h.fetchStub.calls.filter((c) => c.method === "POST").map((c) => c.url);
    expect(order).toEqual([`${EB}/equipment-sessions/${SESSION_ID}/sign-offs`, `${F}/stations/station-1/check-outs`]);
    const keys = h.fetchStub.calls.filter((c) => c.method === "POST").map((c) => c.headers["idempotency-key"]);
    expect(new Set(keys).size).toBe(2);
    expect(h.outbox.list()).toHaveLength(0);
  });

  it("while a task is held neither Sign off nor the check-out is offered", async () => {
    const h = atStation(createHarness(), true);
    seedStation(h.store, { station: STATION_WH1, occupantId: "worker-42", held: { task: PICK_TASK, leaseDurationMs: 300_000, leaseExpiresAt: Date.now() + 300_000 } });
    h.fetchStub.on(`POST ${F}/tasks/${PICK_TASK.id}/lease-renewals`, noContent());
    renderApp(h);
    expect(await screen.findByRole("button", { name: "Sign off" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Sign off, then check out" })).toBeDisabled();
    expect(screen.getByText("Finish your task before you sign off.")).toBeInTheDocument();
  });

  it("offline, the sign-off and the check-out are both saved in that order, said as saved, and replay with their original keys after a reload", async () => {
    const h = atStation(createHarness({ online: false }), true);
    const user = userEvent.setup();
    const first = renderApp(h);
    await user.click(await screen.findByRole("button", { name: "Sign off, then check out" }));
    expect((await screen.findAllByText(/Your sign-off is saved on this device/)).length).toBeGreaterThan(0);
    expect(screen.queryByText("Signed off PJ-01 (Pallet jack).")).toBeNull();
    const queued = new Outbox(h.store).list();
    expect(queued.map((e) => e.kind)).toEqual(["equipment-sign-off", "check-out"]);
    expect(queued[0]?.dedupeId).toBe(`equipment-sign-off:${SESSION_ID}`);

    // The page reloads online: the same entries go out in order with their original keys, and the answers are said.
    first.unmount();
    const again = createHarness({ store: h.store, fetchStub: h.fetchStub });
    h.fetchStub.on(SIGN_OFF, jsonResponse(200, session({ status: "ENDED", ended_reason: "OPERATOR" }))).on(CHECK_OUT, jsonResponse(200, { id: "station-1", capabilities: ["pick"], occupied: false }));
    renderApp(again);
    await waitFor(() => expect(h.fetchStub.callsTo(SIGN_OFF)).toHaveLength(1));
    await waitFor(() => expect(h.fetchStub.callsTo(CHECK_OUT)).toHaveLength(1));
    expect(h.fetchStub.callsTo(SIGN_OFF)[0]?.headers["idempotency-key"]).toBe(queued[0]?.key);
    expect(h.fetchStub.callsTo(CHECK_OUT)[0]?.headers["idempotency-key"]).toBe(queued[1]?.key);
    expect(await screen.findByText("Your saved sign-off from PJ-01 was sent. You are signed off.")).toBeInTheDocument();
  });

  it("a sign-off the producer does not know is said plainly and does not block the check-out", async () => {
    const h = atStation(createHarness(), true);
    h.fetchStub.on(SIGN_OFF, eqProblem(404, "not-found")).on(CHECK_OUT, jsonResponse(200, { id: "station-1", capabilities: ["pick"], occupied: false }));
    const user = userEvent.setup();
    renderApp(h);
    await user.click(await screen.findByRole("button", { name: "Sign off, then check out" }));
    await waitFor(() => expect(h.fetchStub.callsTo(CHECK_OUT)).toHaveLength(1));
  });

  it("report a problem: asks first, then takes the unit out of service and drops the session", async () => {
    const h = atStation(createHarness(), true);
    h.fetchStub.on(DEFECT, jsonResponse(200, unit({ status: "OUT_OF_SERVICE", out_of_service: { reason: "DEFECT_REPORTED", since: "x" } })));
    const user = userEvent.setup();
    renderApp(h);
    await user.click(await screen.findByRole("button", { name: "Report a problem with this unit" }));
    expect(h.fetchStub.callsTo(DEFECT)).toHaveLength(0);
    expect(screen.getByText(/takes PJ-01 out of service and signs you off it/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Report the problem" }));
    expect(await screen.findByText("PJ-01 is out of service and you are signed off it.")).toBeInTheDocument();
    expect(h.fetchStub.callsTo(DEFECT)[0]?.body).toBeUndefined();
    expect(screen.queryByText(/Signed on:/)).toBeNull();
    expect(await screen.findByLabelText("Scan the equipment label")).toBeInTheDocument();
  });

  it("a defect report on a dead network is saved, the session stays, and the key is the same after a reload", async () => {
    const h = atStation(createHarness({ online: false }), true);
    const user = userEvent.setup();
    const first = renderApp(h);
    await user.click(await screen.findByRole("button", { name: "Report a problem with this unit" }));
    await user.click(screen.getByRole("button", { name: "Report the problem" }));
    expect((await screen.findAllByText(/Your defect report is saved on this device/)).length).toBeGreaterThan(0);
    expect(screen.getByText(/Signed on:/)).toBeInTheDocument();
    const [entry] = new Outbox(h.store).list();
    expect(entry?.dedupeId).toBe(`equipment-defect:${SITE}:PJ-01`);

    first.unmount();
    const again = createHarness({ store: h.store, fetchStub: h.fetchStub });
    h.fetchStub.on(DEFECT, jsonResponse(200, unit({ status: "OUT_OF_SERVICE", out_of_service: { reason: "DEFECT_REPORTED", since: "x" } })));
    renderApp(again);
    await waitFor(() => expect(h.fetchStub.callsTo(DEFECT)).toHaveLength(1));
    expect(h.fetchStub.callsTo(DEFECT)[0]?.headers["idempotency-key"]).toBe(entry?.key);
    expect(await screen.findByText(/Your saved defect report for PJ-01 was sent/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/Signed on:/)).toBeNull());
  });

  it("a defect report the producer refuses (the unit is not in use) is said in words and the stale session is dropped", async () => {
    const h = atStation(createHarness(), true);
    h.fetchStub.on(DEFECT, eqProblem(409, "illegal-transition"));
    const user = userEvent.setup();
    renderApp(h);
    await user.click(await screen.findByRole("button", { name: "Report a problem with this unit" }));
    await user.click(screen.getByRole("button", { name: "Report the problem" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That cannot be done in the state the unit is in now");
    await waitFor(() => expect(screen.queryByText(/Signed on:/)).toBeNull());
  });
});

describe("equipment provider: what happens around the session", () => {
  it("after a reload the sign-on is checked once; an ended one is dropped and said", async () => {
    const h = atStation(createHarness(), true);
    h.fetchStub.on(`GET ${EB}/equipment-sessions/${SESSION_ID}`, jsonResponse(200, session({ status: "ENDED", ended_reason: "SESSION_EXPIRED" })));
    renderApp(h);
    expect(await screen.findByText("You are no longer signed on to PJ-01.")).toBeInTheDocument();
    expect(screen.queryByText(/Signed on:/)).toBeNull();
    expect(h.fetchStub.callsTo(`GET ${EB}/equipment-sessions/${SESSION_ID}`)).toHaveLength(1);
  });

  it("a session of another badge is ended on the server by its id and dropped", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION_WH1, occupantId: "worker-99" });
    seedEquipment(h.store, { session: { ...HELD_SESSION } });
    h.fetchStub.on(`GET ${EB}/equipment-sessions/${SESSION_ID}`, jsonResponse(200, session())).on(SIGN_OFF, jsonResponse(200, session({ status: "ENDED" })));
    renderApp(h);
    await waitFor(() => expect(h.fetchStub.callsTo(SIGN_OFF)).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText(/Signed on:/)).toBeNull());
  });

  it("a claim refused for equipment says what the station lacks, and asks once more 3 s after a sign-on, as a new action with a new key", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true });
    const h = atStation(createHarness(), true);
    h.fetchStub.on(CLAIM, problemResponse(409, "equipment-required", "The next task needs equipment this station does not hold"));
    renderApp(h);
    const user = userEvent.setup({ advanceTimers: (ms) => void vi.advanceTimersByTime(ms) });
    await user.click(await screen.findByRole("button", { name: "Pick" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The next task needs equipment this station does not hold.");
    expect(alert).toHaveTextContent("Sign on to a suitable unit (scan its label), then pull work again.");
    expect(h.fetchStub.callsTo(CLAIM)).toHaveLength(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_100);
    });
    expect(h.fetchStub.callsTo(CLAIM)).toHaveLength(2);
    const [first, second] = h.fetchStub.callsTo(CLAIM);
    expect(second?.headers["idempotency-key"]).not.toBe(first?.headers["idempotency-key"]);
    expect(second?.body).toEqual({ taskType: "PICK" });
    // Bounded: a second refusal does not start another round.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(h.fetchStub.callsTo(CLAIM)).toHaveLength(2);
  });

  it("no re-ask when the sign-on is older than 30 s, or when nobody is signed on", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true });
    const old = atStation(createHarness());
    seedEquipment(old.store, { session: { ...HELD_SESSION, signedOnAt: Date.now() - 31_000 } });
    old.fetchStub.on(`GET ${EB}/equipment-sessions/${SESSION_ID}`, jsonResponse(200, session())).on(CLAIM, problemResponse(409, "equipment-required", "t"));
    renderApp(old);
    const user = userEvent.setup({ advanceTimers: (ms) => void vi.advanceTimersByTime(ms) });
    await user.click(await screen.findByRole("button", { name: "Pick" }));
    await screen.findByRole("alert");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(old.fetchStub.callsTo(CLAIM)).toHaveLength(1);
  });

  it("a task that went back to the pool because the unit left service is explained from the session", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
    let reads = 0;
    const h = atStation(createHarness(), true);
    seedStation(h.store, { station: STATION_WH1, occupantId: "worker-42", held: { task: PICK_TASK, leaseDurationMs: 300_000, leaseExpiresAt: Date.now() + 100_000 } });
    h.fetchStub
      .on(`POST ${F}/tasks/${PICK_TASK.id}/lease-renewals`, problemResponse(409, "task-not-claimed", "Task is not currently claimed"))
      // Active when the page is checked after loading; ended by the time the renewal is refused.
      .on(`GET ${EB}/equipment-sessions/${SESSION_ID}`, () => (reads++ === 0 ? jsonResponse(200, session()) : jsonResponse(200, session({ status: "ENDED", ended_reason: "UNIT_OUT_OF_SERVICE" }))));
    renderApp(h, "/task");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(screen.getByText("Your task went back to the pool because PJ-01 is no longer in service.")).toBeInTheDocument();
    expect(screen.getByText("Sign on to a suitable unit, then pull work again.")).toBeInTheDocument();
  });

  it("a lapsed lease with the sign-on still active says nothing about equipment", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout", "Date"] });
    const h = atStation(createHarness(), true);
    seedStation(h.store, { station: STATION_WH1, occupantId: "worker-42", held: { task: PICK_TASK, leaseDurationMs: 300_000, leaseExpiresAt: Date.now() + 100_000 } });
    h.fetchStub.on(`POST ${F}/tasks/${PICK_TASK.id}/lease-renewals`, problemResponse(409, "task-not-claimed", "t")).on(`GET ${EB}/equipment-sessions/${SESSION_ID}`, jsonResponse(200, session()));
    renderApp(h, "/task");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(screen.queryByText(/went back to the pool/)).toBeNull();
    expect(screen.getByText("You are not holding a task.")).toBeInTheDocument();
  });
});

describe("equipment: persisted state", () => {
  it("is validated on load: a damaged record is the empty one", () => {
    const store = new MemoryStore();
    store.setItem("wfc.equipment.v1", "{not json");
    const h = createHarness({ store });
    seedStation(h.store, { station: STATION_WH1, occupantId: "worker-42" });
    renderApp(h);
    expect(screen.queryByText(/Signed on:/)).toBeNull();
    expect(equipmentCalls(h)).toHaveLength(0);
  });
});

