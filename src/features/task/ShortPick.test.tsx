import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { jsonResponse, noContent, problemResponse } from "../../test/fetchStub";
import { createHarness, PICK_TASK, renderApp, seedStation, STATION, type Harness } from "../../test/renderApp";

vi.setConfig({ testTimeout: 30_000 });

const SHORT = `POST /api/fulfillment-execution/tasks/${PICK_TASK.id}/pick-shortages`;
const BIN = "WH1-PCK-A01-01-01-A";

function held(h: Harness = createHarness()) {
  seedStation(h.store, { station: STATION, occupantId: "worker-42", held: { task: PICK_TASK, leaseDurationMs: 300_000, leaseExpiresAt: Date.now() + 300_000 } });
  return h;
}
const setup = () => userEvent.setup({ delay: null });
type User = ReturnType<typeof setup>;

async function open(user: User, reason: string, quantity: string) {
  await user.click(screen.getByRole("button", { name: "Report a short pick" }));
  await user.click(screen.getByRole("radio", { name: reason }));
  await user.type(screen.getByLabelText("How many did you pick?"), quantity);
}
const send = (user: User) => user.click(screen.getByRole("button", { name: "Send short pick" }));

describe("short pick report", () => {
  it("needs a reason and a quantity, then sends them with a key and ends the task", async () => {
    const h = held();
    h.fetchStub.on(SHORT, noContent());
    const user = setup();
    renderApp(h, "/task");
    await user.click(screen.getByRole("button", { name: "Report a short pick" }));
    expect(screen.getByRole("button", { name: "Send short pick" })).toBeDisabled();
    await user.click(screen.getByRole("radio", { name: "Not enough in the bin" }));
    await user.type(screen.getByLabelText("How many did you pick?"), "4");
    await send(user);
    expect(await screen.findByText("Short pick reported. The task is closed.")).toBeInTheDocument();
    const call = h.fetchStub.callsTo(SHORT)[0];
    expect(call?.body).toEqual({ stationId: "station-1", reason: "INSUFFICIENT", pickedQuantity: 4 });
    expect(call?.headers["idempotency-key"]).toMatch(/\S{8,}/);
    expect(screen.getByText("You are not holding a task.")).toBeInTheDocument();
  });

  it("a task that does not name the bin and item: says so, takes both by scan and sends a new action", async () => {
    const h = held();
    h.fetchStub.on(SHORT, (call) =>
      (call.body as { binId?: string }).binId === undefined ? problemResponse(422, "pick-shortage-bin-required", "binId and sku are required") : noContent(),
    );
    const user = setup();
    renderApp(h, "/task");
    await open(user, "Nothing there", "0");
    await send(user);
    expect(await screen.findByText("This task does not say which bin and item to report.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Scan the bin you picked from"), `${BIN}{Enter}`);
    await user.type(await screen.findByLabelText("Scan or type the SKU asked for"), "SKU-1{Enter}");
    await send(user);
    expect(await screen.findByText("Short pick reported. The task is closed.")).toBeInTheDocument();
    const [first, second] = h.fetchStub.callsTo(SHORT);
    expect(second?.body).toEqual({ stationId: "station-1", reason: "NOT_FOUND", pickedQuantity: 0, binId: BIN, sku: "SKU-1" });
    expect(second?.headers["idempotency-key"]).not.toBe(first?.headers["idempotency-key"]);
  });

  it("a product barcode is not taken as the SKU", async () => {
    const user = setup();
    renderApp(held(), "/task");
    await user.click(screen.getByRole("button", { name: "Report a short pick" }));
    await user.type(screen.getByLabelText("Scan the bin you picked from"), `${BIN}{Enter}`);
    await user.type(await screen.findByLabelText("Scan or type the SKU asked for"), "2345600001117{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("That is a product barcode, not the SKU code.");
  });

  it("offline: saved, shown as saved, not as done, and replayed with the same key", async () => {
    const h = held(createHarness({ online: false }));
    h.fetchStub.on(SHORT, noContent());
    const user = setup();
    renderApp(h, "/task");
    await open(user, "Damaged", "1");
    await send(user);
    expect(await screen.findByText("Short pick saved on this device.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Complete task" })).not.toBeInTheDocument();
    const key = h.outbox.list()[0]?.key;
    h.connectivity.setBrowserOnline(true);
    await h.services.runner.flush();
    expect(await screen.findByText("Short pick reported. The task is closed.")).toBeInTheDocument();
    expect(h.fetchStub.callsTo(SHORT)[0]?.headers["idempotency-key"]).toBe(key);
  });

  it("a claim that is gone drops the task", async () => {
    const h = held();
    h.fetchStub.on(SHORT, problemResponse(409, "task-not-claimed", "Task is not currently claimed"));
    const user = setup();
    renderApp(h, "/task");
    await open(user, "Damaged", "1");
    await send(user);
    expect(await screen.findByRole("alert")).toHaveTextContent("You no longer hold this task");
    expect(screen.getByText("You are not holding a task.")).toBeInTheDocument();
  });

  it("is offered on a pick only, and can be closed without sending", async () => {
    const h = held();
    h.fetchStub.on("GET /unused", jsonResponse(200, {}));
    const user = setup();
    renderApp(h, "/task");
    await user.click(screen.getByRole("button", { name: "Report a short pick" }));
    await user.click(screen.getByRole("button", { name: "Back to the pick" }));
    expect(screen.getByRole("button", { name: "Complete task" })).toBeInTheDocument();
    expect(h.fetchStub.calls).toHaveLength(0);
  });
});
