import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, vi } from "vitest";
import { EB, HELD_SESSION, SESSION_ID, SITE, STATION_WH1, checklist, eqProblem, inspection, page, palletJack, reachTruck, seedEquipment, session, unit, unitUrl } from "../test/equipmentFixtures";
import { jsonResponse, problemResponse } from "../test/fetchStub";
import { expectFloorAccessible } from "../test/a11y";
import { createHarness, renderApp, seedStation, STATION, type Harness } from "../test/renderApp";

vi.setConfig({ testTimeout: 30_000 });

// Equipment: the card, the checklist and every notice an operator can reach, in each state.

const F = "/api/fulfillment-execution";
type User = ReturnType<typeof userEvent.setup>;

function at(h: Harness, held = false) {
  seedStation(h.store, { station: STATION_WH1, occupantId: "worker-42" });
  if (held) seedEquipment(h.store, { session: { ...HELD_SESSION, signedOnAt: Date.now() } });
  h.fetchStub.on(`GET ${EB}/equipment-types/pallet-jack`, jsonResponse(200, palletJack)).on(`GET ${EB}/equipment-types/reach-truck`, jsonResponse(200, reachTruck));
  if (held) h.fetchStub.on(`GET ${EB}/equipment-sessions/${SESSION_ID}`, jsonResponse(200, session()));
  return h;
}
const scan = async (user: User, code: string) => user.type(await screen.findByLabelText("Scan the equipment label"), `${code}{Enter}`);
const rt = (over = {}) => unit({ unit_code: "RT-01", type_code: "reach-truck", status: "AWAITING_INSPECTION", ...over });

describe("accessibility: equipment card", () => {
  it("idle: the scan field, the list of units (closed) and nothing else", async () => {
    const { container } = renderApp(at(createHarness()));
    await screen.findByLabelText("Scan the equipment label");
    await expectFloorAccessible(container);
  });

  it("the site is asked for, on a station whose location code names none", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION, occupantId: "worker-42" });
    const { container } = renderApp(h);
    await screen.findByLabelText("Site code");
    await expectFloorAccessible(container);
  });

  it("the site typed on this device is shown, with a way to change it", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION, occupantId: "worker-42" });
    h.store.setItem("wfc.equipment.v1", JSON.stringify({ site: "WH2", session: null }));
    const { container } = renderApp(h);
    await screen.findByRole("button", { name: "Change the site" });
    await expectFloorAccessible(container);
  });

  it("the list of available units, open", async () => {
    const h = at(createHarness());
    h.fetchStub
      .on(`GET ${EB}/sites/${SITE}/equipment-units?status=AVAILABLE&limit=500`, page([unit()]))
      .on(`GET ${EB}/sites/${SITE}/equipment-units?status=AWAITING_INSPECTION&limit=500`, page([rt({ unit_id: "u2" })]))
      .on(`GET ${EB}/equipment-types?limit=500`, page([palletJack, reachTruck]));
    const user = userEvent.setup();
    const { container } = renderApp(h);
    await user.click(await screen.findByText("Pick from the available units"));
    await screen.findByRole("list", { name: "Units you can sign on to" });
    await expectFloorAccessible(container);
  });

  it("the list of units failing to load: a named alert", async () => {
    const h = at(createHarness());
    h.fetchStub.on(`GET ${EB}/sites/${SITE}/equipment-units?status=AVAILABLE&limit=500`, eqProblem(503, "temporarily-unavailable")).on(`GET ${EB}/sites/${SITE}/equipment-units?status=AWAITING_INSPECTION&limit=500`, page([])).on(`GET ${EB}/equipment-types?limit=500`, page([]));
    const user = userEvent.setup();
    const { container } = renderApp(h);
    await user.click(await screen.findByText("Pick from the available units"));
    await screen.findByText(/equipment service is busy/);
    await expectFloorAccessible(container);
  });

  it("a scan refused before any request", async () => {
    const user = userEvent.setup();
    const { container } = renderApp(at(createHarness()));
    await scan(user, "00012345678905");
    await screen.findByRole("alert");
    await expectFloorAccessible(container);
  });

  it.each([
    ["out of service", { status: "OUT_OF_SERVICE", out_of_service: { reason: "DAMAGE", since: "x" } }],
    ["in use by another operator", { status: "IN_USE" }],
    ["charging", { status: "CHARGING" }],
  ])("a unit that is %s: the notice", async (_name, over) => {
    const h = at(createHarness());
    h.fetchStub.on(`GET ${unitUrl("PJ-01")}`, jsonResponse(200, unit(over as never)));
    const user = userEvent.setup();
    const { container } = renderApp(h);
    await scan(user, "PJ-01");
    await screen.findByRole("alert");
    await expectFloorAccessible(container);
  });

  it("signed on: the unit, Sign off, Report a problem, and the success notice", async () => {
    const h = at(createHarness());
    h.fetchStub.on(`GET ${unitUrl("PJ-01")}`, jsonResponse(200, unit())).on(`POST ${unitUrl("PJ-01")}/sessions`, jsonResponse(201, session()));
    const user = userEvent.setup();
    const { container } = renderApp(h);
    await scan(user, "PJ-01");
    await screen.findByText("Signed on: PJ-01 (Pallet jack)");
    await expectFloorAccessible(container);
  });

  it("signed on, a task in hand: Sign off and the check-out are disabled with the reason", async () => {
    const h = at(createHarness(), true);
    seedStation(h.store, { station: STATION_WH1, occupantId: "worker-42", held: { task: { id: "t-1", type: "PICK", status: "CLAIMED" }, leaseDurationMs: 300_000, leaseExpiresAt: Date.now() + 300_000 } });
    h.fetchStub.on(`POST ${F}/tasks/t-1/lease-renewals`, jsonResponse(204, undefined));
    const { container } = renderApp(h);
    await screen.findByText("Finish your task before you sign off.");
    await expectFloorAccessible(container);
  });

  it("signed on: the defect report asks first", async () => {
    const user = userEvent.setup();
    const { container } = renderApp(at(createHarness(), true));
    await user.click(await screen.findByRole("button", { name: "Report a problem with this unit" }));
    await screen.findByRole("button", { name: "Report the problem" });
    await expectFloorAccessible(container);
  });

  it("a defect report saved on a dead network, and a sign-off saved on a dead network", async () => {
    const user = userEvent.setup();
    const h = at(createHarness({ online: false }), true);
    const { container } = renderApp(h);
    await user.click(await screen.findByRole("button", { name: "Report a problem with this unit" }));
    await user.click(screen.getByRole("button", { name: "Report the problem" }));
    await screen.findAllByText(/Your defect report is saved on this device/);
    await expectFloorAccessible(container);
  });

  it("a sign-off saved on a dead network: the card offers the scan again and says the sign-off is saved", async () => {
    const user = userEvent.setup();
    const h = at(createHarness({ online: false }), true);
    const { container } = renderApp(h);
    await user.click(await screen.findByRole("button", { name: "Sign off" }));
    await screen.findAllByText(/Your sign-off is saved on this device/);
    await expectFloorAccessible(container);
  });

  it("a claim refused for equipment: the notice with what to do", async () => {
    const h = at(createHarness());
    h.fetchStub.on(`POST ${F}/stations/station-1/task-claims`, problemResponse(409, "equipment-required", "The next task needs equipment this station does not hold"));
    const user = userEvent.setup();
    const { container } = renderApp(h);
    await user.click(await screen.findByRole("button", { name: "Pick" }));
    await screen.findByText(/Sign on to a suitable unit/);
    await expectFloorAccessible(container);
  });

  it("equipment not set up here (no route in the gateway)", async () => {
    const h = at(createHarness());
    h.fetchStub.on(`GET ${unitUrl("PJ-01")}`, new Response("<html></html>", { status: 404, headers: { "Content-Type": "text/html" } }));
    const user = userEvent.setup();
    const { container } = renderApp(h);
    await scan(user, "PJ-01");
    await screen.findByText("Equipment sign-on is not set up here.");
    await expectFloorAccessible(container);
  });
});

describe("accessibility: pre-use checklist", () => {
  function onChecklist() {
    const h = at(createHarness());
    h.fetchStub.on(`GET ${unitUrl("RT-01")}`, jsonResponse(200, rt())).on(`GET ${EB}/equipment-checklist-templates/pre-use/versions/1`, jsonResponse(200, checklist));
    return h;
  }

  it("loading, then the checklist with nothing answered, then every item answered", async () => {
    const user = userEvent.setup();
    const { container } = renderApp(onChecklist(), "/equipment/inspection/RT-01");
    await screen.findByText("Loading the checklist...");
    await expectFloorAccessible(container);
    await screen.findByRole("heading", { name: /Pre-use check: RT-01/ });
    await expectFloorAccessible(container);
    for (const item of checklist.items) await user.click(within(screen.getByRole("group", { name: new RegExp(item.text) })).getByRole("button", { name: "OK" }));
    await expectFloorAccessible(container);
  });

  it("a failed check: the unit is out of service, what failed, the way back", async () => {
    const h = onChecklist();
    h.fetchStub.on(`POST ${unitUrl("RT-01")}/inspections`, jsonResponse(201, inspection({ result: "FAIL", failed_item_codes: ["horn"] })));
    const user = userEvent.setup();
    const { container } = renderApp(h, "/equipment/inspection/RT-01");
    await screen.findByRole("heading", { name: /Pre-use check: RT-01/ });
    for (const item of checklist.items) await user.click(within(screen.getByRole("group", { name: new RegExp(item.text) })).getByRole("button", { name: "Defect" }));
    await user.click(screen.getByRole("button", { name: "Send the checklist" }));
    await screen.findByText("RT-01 has been taken out of service. Choose another unit.");
    await expectFloorAccessible(container);
  });

  it("answers refused: the notice above the checklist", async () => {
    const h = onChecklist();
    h.fetchStub.on(`POST ${unitUrl("RT-01")}/inspections`, eqProblem(422, "required-item-unanswered"));
    const user = userEvent.setup();
    const { container } = renderApp(h, "/equipment/inspection/RT-01");
    await screen.findByRole("heading", { name: /Pre-use check: RT-01/ });
    for (const item of checklist.items) await user.click(within(screen.getByRole("group", { name: new RegExp(item.text) })).getByRole("button", { name: "OK" }));
    await user.click(screen.getByRole("button", { name: "Send the checklist" }));
    await screen.findByText("Not every item of the checklist was answered.");
    await expectFloorAccessible(container);
  });

  it("a unit with no checklist to answer, a read that failed, and a device with no site", async () => {
    const blocked = createHarness();
    seedStation(blocked.store, { station: STATION_WH1, occupantId: "worker-42" });
    blocked.fetchStub.on(`GET ${unitUrl("RT-01")}`, jsonResponse(200, rt({ status: "CHARGING" })));
    const a = renderApp(blocked, "/equipment/inspection/RT-01");
    await screen.findByText("RT-01 is charging. Choose another unit.");
    await expectFloorAccessible(a.container);
    a.unmount();

    const failed = createHarness();
    seedStation(failed.store, { station: STATION_WH1, occupantId: "worker-42" });
    failed.fetchStub.on(`GET ${unitUrl("RT-01")}`, eqProblem(404, "not-found"));
    const b = renderApp(failed, "/equipment/inspection/RT-01");
    await screen.findByRole("alert");
    await expectFloorAccessible(b.container);
    b.unmount();

    const noSite = createHarness();
    seedStation(noSite.store, { station: STATION, occupantId: "worker-42" });
    const c = renderApp(noSite, "/equipment/inspection/RT-01");
    await screen.findByText(/does not know the site yet/);
    await expectFloorAccessible(c.container);
  });
});
