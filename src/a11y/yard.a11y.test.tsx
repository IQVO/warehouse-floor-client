import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, vi } from "vitest";
import { HOSTLER_KEY } from "../features/yard/hostlerState";
import { YARD_PREFS_KEY } from "../features/yard/yardPrefs";
import { jsonResponse } from "../test/fetchStub";
import { expectFloorAccessible } from "../test/a11y";
import { createHarness, renderApp, type Harness } from "../test/renderApp";
import { YB, checkIn, move, trailer, visit, yardProblem } from "../test/yardFixtures";

vi.setConfig({ testTimeout: 30_000 });

// Yard: gate clerk, hostler and dock operator, in every state an operator can reach.

type User = ReturnType<typeof userEvent.setup>;
const userEv = (): User => userEvent.setup({ delay: null });

function wedge(label: string, code: string) {
  const input = screen.getByLabelText(label);
  fireEvent.change(input, { target: { value: code } });
  fireEvent.keyDown(input, { key: "Enter" });
}

function withSite(h: Harness, hostlerRef = ""): Harness {
  h.store.setItem(YARD_PREFS_KEY, JSON.stringify({ siteId: "WH1", hostlerRef }));
  return h;
}

// --- gate -------------------------------------------------------------------------------------------------------

async function fillCheckIn(user: User) {
  await user.type(screen.getByLabelText("Carrier"), "Acme Freight");
  await user.type(screen.getByLabelText("Tractor plate"), "abc1234");
  await user.selectOptions(screen.getByLabelText("Purpose"), "LIVE_UNLOAD");
  wedge("Scan the trailer unit number", "TRL-4471");
  await user.selectOptions(await screen.findByLabelText("Kind of trailer 1"), "DRY_VAN");
  await user.selectOptions(screen.getByLabelText("Load state 1"), "LOADED");
  await user.type(screen.getByLabelText("Seal number 1 (optional)"), "S-100");
}

describe("accessibility: gate clerk", () => {
  it("asking for the site first", async () => {
    const { container } = renderApp(createHarness(), "/yard/gate");
    await screen.findByRole("button", { name: "Check in" });
    await expectFloorAccessible(container);
  });

  it("check-in form: empty, then with a scanned trailer, its kind, load state, seal and seal strength", async () => {
    const user = userEv();
    const { container } = renderApp(withSite(createHarness()), "/yard/gate");
    await screen.findByLabelText("Tractor plate");
    await expectFloorAccessible(container);
    await fillCheckIn(user);
    await screen.findByLabelText("Seal strength 1 (optional)");
    await expectFloorAccessible(container);
  });

  it("check-in: the driver is told where to go", async () => {
    const h = withSite(createHarness());
    h.fetchStub.on(`POST ${YB}/visits`, jsonResponse(201, checkIn()));
    const user = userEv();
    const { container } = renderApp(h, "/yard/gate");
    await fillCheckIn(user);
    await user.click(screen.getByRole("button", { name: "Check in this truck" }));
    await screen.findByText("Where the driver goes");
    await expectFloorAccessible(container);
  });

  it("check-in refused for a reason the clerk can fix: alert with the form kept", async () => {
    const h = withSite(createHarness());
    h.fetchStub.on(`POST ${YB}/visits`, yardProblem(409, "no-free-spot", "No free spot"));
    const user = userEv();
    const { container } = renderApp(h, "/yard/gate");
    await fillCheckIn(user);
    await user.click(screen.getByRole("button", { name: "Check in this truck" }));
    await screen.findByRole("alert");
    await expectFloorAccessible(container);
  });

  it("a suspended carrier: the truck is turned away and the form is gone", async () => {
    const h = withSite(createHarness());
    h.fetchStub.on(`POST ${YB}/visits`, yardProblem(409, "carrier-suspended", "The carrier is suspended"));
    const user = userEv();
    const { container } = renderApp(h, "/yard/gate");
    await fillCheckIn(user);
    await user.click(screen.getByRole("button", { name: "Check in this truck" }));
    await screen.findByRole("heading", { name: "ABC1234 is turned away" });
    await expectFloorAccessible(container);
  });

  it("reject at the gate: the form, its refusal alert, and the recorded result", async () => {
    const h = withSite(createHarness());
    h.fetchStub.on(`POST ${YB}/visit-rejections`, jsonResponse(201, visit({ state: "REJECTED", rejectionReason: "APPOINTMENT_REQUIRED" })));
    const user = userEv();
    const { container } = renderApp(h, "/yard/gate");
    await user.click(screen.getByRole("button", { name: "Reject" }));
    await user.type(screen.getByLabelText("Carrier"), "Acme");
    await user.type(screen.getByLabelText("Tractor plate"), "abc1234");
    await expectFloorAccessible(container);
    await user.click(screen.getByRole("button", { name: "Reject at the gate" }));
    await screen.findByRole("alert");
    await expectFloorAccessible(container);
    await user.selectOptions(screen.getByLabelText("Reason"), "APPOINTMENT_REQUIRED");
    await user.click(screen.getByRole("button", { name: "Reject at the gate" }));
    await screen.findByText(/was turned away and the refusal is recorded/);
    await expectFloorAccessible(container);
  });

  describe("check out", () => {
    const READY = trailer({ trailerId: "trl-1", unitNumber: "TRL-4471", state: "DOCKED", location: { kind: "DOOR", code: "WH1-DOCK-IN-01" }, doorWork: "DONE", openMoveId: null });
    const BUSY = trailer({ trailerId: "trl-2", unitNumber: "TRL-9", visitId: "visit-1", state: "DOCKED", location: { kind: "DOOR", code: "WH1-DOCK-IN-02" }, doorWork: "IN_PROGRESS", openMoveId: null });

    function atCheckOut(): Harness {
      const h = withSite(createHarness());
      h.fetchStub.on(`GET ${YB}/visits?siteId=WH1&state=CHECKED_IN&limit=500`, jsonResponse(200, { items: [visit({ visitId: "visit-1", tractorPlate: "ABC1234" })] }));
      h.fetchStub.on(`GET ${YB}/trailers?siteId=WH1&limit=500`, jsonResponse(200, { items: [READY, BUSY] }));
      return h;
    }

    it("the list of trucks, one chosen with its trailers to take out, and the done notice", async () => {
      const h = atCheckOut();
      h.fetchStub.on(`POST ${YB}/visits/visit-1/check-outs`, jsonResponse(200, visit({ state: "CHECKED_OUT", trailersOut: ["trl-1"] })));
      const user = userEv();
      const { container } = renderApp(h, "/yard/gate");
      await user.click(screen.getByRole("button", { name: "Check out" }));
      await screen.findByLabelText("Tractor plate");
      await user.click(await screen.findByRole("button", { name: "ABC1234" }));
      await screen.findByLabelText("Take out TRL-4471");
      await expectFloorAccessible(container);
      await user.click(screen.getByRole("button", { name: "Check out this truck" }));
      await screen.findByText("ABC1234 is checked out.");
      await expectFloorAccessible(container);
    });

    it("the list cannot be loaded", async () => {
      const h = withSite(createHarness());
      h.fetchStub.on(`GET ${YB}/visits?siteId=WH1&state=CHECKED_IN&limit=500`, yardProblem(503, "unavailable", "Unavailable"));
      h.fetchStub.on(`GET ${YB}/trailers?siteId=WH1&limit=500`, yardProblem(503, "unavailable", "Unavailable"));
      const user = userEv();
      const { container } = renderApp(h, "/yard/gate");
      await user.click(screen.getByRole("button", { name: "Check out" }));
      await screen.findByRole("alert");
      await expectFloorAccessible(container);
    });
  });
});

// --- hostler ----------------------------------------------------------------------------------------------------

const MINE = `GET ${YB}/moves?siteId=WH1&state=CLAIMED&limit=500`;
const CLAIMS = `POST ${YB}/moves/claims`;
const CLAIMED = move({
  moveId: "mv-9",
  performer: "HOSTLER",
  hostlerRef: "host-1",
  from: { kind: "SPOT", code: "WH1-YARD-01" },
  to: { kind: "SPOT", code: "WH1-YARD-02" },
  reason: "RELOCATE",
  priority: { band: 3, dueBy: "2026-11-06T15:30:00Z" },
  leaseExpiresAt: "2026-11-06T12:05:00Z",
});

function asHostler(): Harness {
  const h = withSite(createHarness(), "host-1");
  h.fetchStub.on(MINE, jsonResponse(200, { items: [] }));
  h.fetchStub.on(`GET ${YB}/trailers/trl-1`, jsonResponse(200, trailer({ unitNumber: "TRL-4471" })));
  return h;
}

describe("accessibility: hostler", () => {
  it("nothing claimed yet", async () => {
    const { container } = renderApp(asHostler(), "/yard/hostler");
    await screen.findByRole("button", { name: "Claim next move" });
    await expectFloorAccessible(container);
  });

  it("nothing waiting: the calm notice", async () => {
    const h = asHostler();
    h.fetchStub.on(CLAIMS, yardProblem(409, "no-claimable-move", "Nothing to claim"));
    const user = userEv();
    const { container } = renderApp(h, "/yard/hostler");
    await user.click(screen.getByRole("button", { name: "Claim next move" }));
    await screen.findByRole("status");
    await expectFloorAccessible(container);
  });

  it("a claimed move: from, to, why, due, lease and the place scan; then a different place with its kind and reason", async () => {
    const h = asHostler();
    h.fetchStub.on(CLAIMS, jsonResponse(201, CLAIMED, { Date: "Fri, 06 Nov 2026 12:00:00 GMT" }));
    const user = userEv();
    const { container } = renderApp(h, "/yard/hostler");
    await user.click(screen.getByRole("button", { name: "Claim next move" }));
    await screen.findByText("Your move");
    await expectFloorAccessible(container);
    wedge("Scan the spot or door where the trailer is", "WH1-DOCK-OUT-02");
    await screen.findByLabelText("A door");
    await expectFloorAccessible(container);
  });

  it("the planned place scanned: Complete move is enabled; a refusal on completing is an alert", async () => {
    const h = asHostler();
    h.fetchStub.on(CLAIMS, jsonResponse(201, CLAIMED, { Date: "Fri, 06 Nov 2026 12:00:00 GMT" }));
    h.fetchStub.on(`POST ${YB}/moves/mv-9/completions`, yardProblem(409, "location-occupied", "Occupied"));
    const user = userEv();
    const { container } = renderApp(h, "/yard/hostler");
    await user.click(screen.getByRole("button", { name: "Claim next move" }));
    await screen.findByText("Your move");
    wedge("Scan the spot or door where the trailer is", "WH1-YARD-02");
    await user.click(await screen.findByRole("button", { name: "Complete move" }));
    await screen.findByRole("alert");
    await expectFloorAccessible(container);
  });

  it("a run-out lease says so", async () => {
    const h = asHostler();
    h.store.setItem(HOSTLER_KEY, JSON.stringify({ move: CLAIMED, leaseDeadline: Date.now() - 5000 }));
    h.fetchStub.on(MINE, jsonResponse(200, { items: [CLAIMED] }));
    const { container } = renderApp(h, "/yard/hostler");
    await screen.findByText(/Your time has run out/);
    await expectFloorAccessible(container);
  });
});

// --- dock -------------------------------------------------------------------------------------------------------

const AT_DOOR_1 = trailer({ trailerId: "trl-1", unitNumber: "TRL-4471", state: "DOCKED", location: { kind: "DOOR", code: "WH1-DOCK-IN-01" }, doorWork: "WAITING", asnNumbers: ["ASN-1001"], openMoveId: null });
const AT_DOOR_2 = trailer({ trailerId: "trl-2", unitNumber: "TRL-9", state: "DOCKED", location: { kind: "DOOR", code: "WH1-DOCK-OUT-01" }, doorWork: "IN_PROGRESS", outboundRef: "SHIP-7", loadState: "EMPTY", openMoveId: null });
const HOLD = trailer({ trailerId: "trl-4", unitNumber: "TRL-44", state: "DOCKED", location: { kind: "DOOR", code: "WH1-DOCK-IN-03" }, doorWork: "WAITING", hold: "DAMAGED", openMoveId: null });
const ARRIVING = trailer({ trailerId: "trl-3", unitNumber: "TRL-33", state: "IN_MOVE", location: null, openMoveId: "mv-3" });
const VISITING = move({ moveId: "mv-3", trailerId: "trl-3", to: { kind: "DOOR", code: "WH1-DOCK-IN-02" }, reason: "TO_DOOR" });

function atDock(trailers = [AT_DOOR_2, AT_DOOR_1, ARRIVING], moves = [VISITING]): Harness {
  const h = withSite(createHarness());
  h.fetchStub.on(`GET ${YB}/trailers?siteId=WH1&limit=500`, jsonResponse(200, { items: trailers }));
  h.fetchStub.on(`GET ${YB}/moves?siteId=WH1&state=CLAIMED&limit=500`, jsonResponse(200, { items: moves }));
  return h;
}

describe("accessibility: dock operator", () => {
  it("trailers at doors: waiting, in progress (with the load-state select) and arriving drivers", async () => {
    const { container } = renderApp(atDock(), "/yard/dock");
    await screen.findByRole("heading", { name: "Door WH1-DOCK-IN-01: TRL-4471" });
    await expectFloorAccessible(container);
  });

  it("a trailer on hold cannot start work, and says why", async () => {
    const { container } = renderApp(atDock([HOLD], []), "/yard/dock");
    await screen.findByRole("heading", { name: /TRL-44/ });
    await expectFloorAccessible(container);
  });

  it("no driver on the way, and a scan that shows one trailer only", async () => {
    const { container } = renderApp(atDock([AT_DOOR_1], []), "/yard/dock");
    await screen.findByText("No driver is on the way to a place.");
    await expectFloorAccessible(container);
  });

  it("confirming the arrival of a driver's own trailer, with a different door and its reason", async () => {
    const user = userEv();
    const { container } = renderApp(atDock(), "/yard/dock");
    await user.click(await screen.findByRole("button", { name: "TRL-33" }));
    await screen.findByText("Confirm the arrival");
    wedge("Scan the spot or door where the trailer is", "WH1-DOCK-IN-03");
    await user.click(await screen.findByLabelText("A door"));
    await expectFloorAccessible(container);
  });

  it("a door that is closed or taken is refused in an alert", async () => {
    const h = atDock();
    h.fetchStub.on(`POST ${YB}/moves/mv-3/completions`, yardProblem(409, "location-occupied", "Occupied"));
    const user = userEv();
    const { container } = renderApp(h, "/yard/dock");
    await user.click(await screen.findByRole("button", { name: "TRL-33" }));
    wedge("Scan the spot or door where the trailer is", "WH1-DOCK-IN-02");
    await user.click(await screen.findByRole("button", { name: "Complete move" }));
    await screen.findByRole("alert");
    await expectFloorAccessible(container);
  });

  it("the yard cannot be read", async () => {
    const h = withSite(createHarness());
    h.fetchStub.on(`GET ${YB}/trailers?siteId=WH1&limit=500`, yardProblem(503, "unavailable", "Unavailable"));
    h.fetchStub.on(`GET ${YB}/moves?siteId=WH1&state=CLAIMED&limit=500`, yardProblem(503, "unavailable", "Unavailable"));
    const { container } = renderApp(h, "/yard/dock");
    await screen.findByRole("alert");
    await expectFloorAccessible(container);
  });

  it("no site chosen yet", async () => {
    const { container } = renderApp(createHarness(), "/yard/dock");
    await screen.findByLabelText(/site/i);
    await expectFloorAccessible(container);
  });
});
