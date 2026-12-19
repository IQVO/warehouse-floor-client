import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, vi } from "vitest";
import type { Task } from "../api/fulfillmentExecution";
import type { OutboxEntry } from "../lib/outbox";
import { noContent, problemResponse } from "../test/fetchStub";
import { expectFloorAccessible } from "../test/a11y";
import { createHarness, PICK_TASK, renderApp, seedStation, STATION, type Harness } from "../test/renderApp";

// axe walks the whole accessibility tree: a case takes 50-300 ms, so the 5 s default is too tight on a busy runner,
// and a timed-out case leaves axe running into the next one.
vi.setConfig({ testTimeout: 30_000 });

// Every station, task and chrome state an operator can reach has no axe violation, a name on every control and a
// 44px+ touch target. The screen tests pin what each state says; this file pins that what it says is reachable.

const B = "/api/fulfillment-execution";

function held(h: Harness, task: Task, leaseMs = 300_000) {
  seedStation(h.store, {
    station: STATION,
    occupantId: "worker-42",
    held: { task, leaseDurationMs: 300_000, leaseExpiresAt: Date.now() + leaseMs },
  });
  return h;
}

const RELOCATE: Task = {
  id: "t-reloc",
  type: "RELOCATE",
  status: "CLAIMED",
  relocation: { planId: "plan-7", moveSeq: 3, kind: "Assign", sku: "SKU-1", toBin: "WH1-FWD-A01-01-02-A", ref: "plan-7:3" },
};
const REPLENISH: Task = {
  id: "t-repl",
  type: "REPLENISH",
  status: "CLAIMED",
  replenishment: { requestId: "req-9", sku: "SKU-1", fromBin: "WH1-RSV-AMB-B02-03-02-C", toBin: "WH1-FWD-AMB-A01-01-01-A", quantity: 24, priority: "URGENT" },
};
const BREAK_CASE: Task = { id: "t-break", type: "BREAK_CASE", status: "CLAIMED", orderRef: "order-42", requiredCapabilities: ["pick"] };
const PACK: Task = { id: "t-pack", type: "PACK", status: "CLAIMED", orderRef: "order-42" };

function stuck(key: string): OutboxEntry {
  return { key, kind: "complete", method: "POST", path: `${B}/tasks/t-1/completions`, meta: {}, createdAt: 1, attempts: 8, stuck: true };
}

describe("accessibility: station screen", () => {
  it("not registered: the registration form", async () => {
    const { container } = renderApp(createHarness());
    await screen.findByLabelText("Station ID");
    await expectFloorAccessible(container);
  });

  it("registered, nobody checked in: the badge scan", async () => {
    const h = createHarness();
    seedStation(h.store, { station: { ...STATION, occupied: false } });
    const { container } = renderApp(h);
    await screen.findByLabelText("Scan your badge");
    await expectFloorAccessible(container);
  });

  it("checked in: the task-type buttons, and the register-again form opened", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION, occupantId: "worker-42" });
    const { container } = renderApp(h);
    await screen.findByRole("button", { name: "Pick" });
    await expectFloorAccessible(container);
    await userEvent.setup({ delay: null }).click(screen.getByText("Register this station again"));
    await screen.findByLabelText("Station ID");
    await expectFloorAccessible(container);
  });

  it("a refusal (problem+json) is shown as an alert", async () => {
    const h = createHarness();
    h.fetchStub.on(`POST ${B}/stations`, problemResponse(422, "station-location-not-workcenter", "Not a work center"));
    const user = userEvent.setup({ delay: null });
    const { container } = renderApp(h);
    await user.type(screen.getByLabelText("Station ID"), "station-1");
    await user.click(screen.getByRole("button", { name: "Register station" }));
    await screen.findByRole("alert");
    await expectFloorAccessible(container);
  });

  it("nothing waiting: the calm status notice", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION, occupantId: "worker-42" });
    h.fetchStub.on(`POST ${B}/stations/station-1/task-claims`, problemResponse(409, "no-claimable-task", "No claimable task"));
    const user = userEvent.setup({ delay: null });
    const { container } = renderApp(h);
    await user.click(screen.getByRole("button", { name: "Pick" }));
    await screen.findByRole("status");
    await expectFloorAccessible(container);
  });

  it("the network answered something that is not JSON: the notice stays readable", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION, occupantId: "worker-42" });
    h.fetchStub.on(`POST ${B}/stations/station-1/task-claims`, new Response("<html>502</html>", { status: 502 }));
    const user = userEvent.setup({ delay: null });
    const { container } = renderApp(h);
    await user.click(screen.getByRole("button", { name: "Pick" }));
    await screen.findByText(/could not be reached|Your request for the next task is saved/);
    await expectFloorAccessible(container);
  });
});

describe("accessibility: the chrome around every screen", () => {
  it("offline, nothing saved: the offline banner with Retry now", async () => {
    const h = createHarness({ online: false });
    seedStation(h.store, { station: STATION, occupantId: "worker-42" });
    const { container } = renderApp(h);
    await screen.findByText("You are offline");
    await expectFloorAccessible(container);
  });

  it("offline with saved actions and stuck ones: both banners", async () => {
    const h = createHarness({ online: false });
    seedStation(h.store, { station: STATION, occupantId: "worker-42" });
    h.fetchStub.on(`POST ${B}/tasks/t-9/completions`, "network-error");
    h.outbox.put({ key: "k-pending", kind: "complete", method: "POST", path: `${B}/tasks/t-9/completions`, meta: {}, createdAt: 1, attempts: 1 });
    h.outbox.put(stuck("k-stuck"));
    const { container } = renderApp(h);
    await screen.findByText(/could not be sent/);
    await expectFloorAccessible(container);
  });

  it("online with saved actions waiting: the sending banner", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION, occupantId: "worker-42" });
    // The replay answers late, so the banner is on screen when it is checked.
    let release: (r: Response) => void = () => undefined;
    h.fetchStub.on(`POST ${B}/tasks/t-9/completions`, () => new Promise<Response>((resolve) => (release = resolve)));
    h.outbox.put({ key: "k-pending", kind: "complete", method: "POST", path: `${B}/tasks/t-9/completions`, meta: {}, createdAt: 1, attempts: 1 });
    const { container } = renderApp(h);
    await screen.findByText("Sending saved actions");
    await expectFloorAccessible(container);
    await act(async () => release(noContent()));
  });

  it("an unknown address: the not-found screen", async () => {
    const { container } = renderApp(createHarness(), "/nowhere");
    await screen.findByRole("heading");
    await expectFloorAccessible(container);
  });
});

describe("accessibility: task screen", () => {
  it("no task in hand", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION });
    const { container } = renderApp(h, "/task");
    await screen.findByText("You are not holding a task.");
    await expectFloorAccessible(container);
  });

  it("PICK: scan the order label, Complete still locked", async () => {
    const { container } = renderApp(held(createHarness(), PICK_TASK), "/task");
    await screen.findByRole("timer");
    await expectFloorAccessible(container);
  });

  it("PICK: a wrong scan is refused in an alert", async () => {
    const user = userEvent.setup({ delay: null });
    const { container } = renderApp(held(createHarness(), PICK_TASK), "/task");
    await user.type(screen.getByLabelText("Scan the order label"), "order-99{Enter}");
    await screen.findByRole("alert");
    await expectFloorAccessible(container);
  });

  it("PICK: the right scan unlocks Complete", async () => {
    const user = userEvent.setup({ delay: null });
    const { container } = renderApp(held(createHarness(), PICK_TASK), "/task");
    await user.type(screen.getByLabelText("Scan the order label"), "order-42{Enter}");
    await screen.findByRole("button", { name: "Complete task" });
    await expectFloorAccessible(container);
  });

  it("an expired lease says so", async () => {
    const { container } = renderApp(held(createHarness(), PICK_TASK, -5_000), "/task");
    await screen.findByText(/Your claim has run out/);
    await expectFloorAccessible(container);
  });

  it("RELOCATE (Assign): source bin, destination and quantity", async () => {
    const { container } = renderApp(held(createHarness(), RELOCATE), "/task");
    await screen.findByRole("timer");
    await expectFloorAccessible(container);
  });

  it("REPLENISH: scans, then the quantity field, then a refusal", async () => {
    const h = held(createHarness(), REPLENISH);
    h.fetchStub.on(`POST ${B}/tasks/t-repl/completions`, problemResponse(422, "invalid-replenishment-confirmation", "Invalid"));
    const user = userEvent.setup({ delay: null });
    const { container } = renderApp(h, "/task");
    await user.type(screen.getByLabelText("Scan the reserve bin"), "WH1-RSV-AMB-B02-03-02-C{Enter}");
    await user.type(await screen.findByLabelText("Scan the pick face"), "WH1-FWD-AMB-A01-01-01-A{Enter}");
    await screen.findByLabelText("Quantity you moved");
    await expectFloorAccessible(container);
    await user.click(screen.getByRole("button", { name: "Complete task" }));
    await screen.findByRole("alert");
    await expectFloorAccessible(container);
  });

  it("BREAK_CASE: the break-the-case card", async () => {
    const { container } = renderApp(held(createHarness(), BREAK_CASE), "/task");
    await screen.findByRole("button", { name: /Break case/ });
    await expectFloorAccessible(container);
  });

  it("PACK: cannot be finished here, and says why", async () => {
    const { container } = renderApp(held(createHarness(), PACK), "/task");
    await screen.findByText(/PACK tasks are finished on their own screens/);
    await expectFloorAccessible(container);
  });

  it("offline completion: saved on this device, with the offline banner", async () => {
    const h = held(createHarness({ online: false }), PICK_TASK);
    h.fetchStub.on(`POST ${B}/tasks/${PICK_TASK.id}/completions`, noContent());
    const user = userEvent.setup({ delay: null });
    const { container } = renderApp(h, "/task");
    await user.type(screen.getByLabelText("Scan the order label"), "order-42{Enter}");
    await user.click(await screen.findByRole("button", { name: "Complete task" }));
    await screen.findByText("Completion saved on this device.");
    await expectFloorAccessible(container);
  });
});
