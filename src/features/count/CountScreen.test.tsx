import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { jsonResponse, problemResponse } from "../../test/fetchStub";
import { createHarness, renderApp, seedStation, STATION, type Harness } from "../../test/renderApp";

vi.setConfig({ testTimeout: 30_000 });

const IS = "/api/inventory-storage";
const BIN = "WH1-STOR-AMB-A01-01-01-A";
const LIST = `GET ${IS}/count-tasks?siteId=WH1&state=OPEN&limit=500`;
const COUNT = `POST ${IS}/bins/${BIN}/cycle-counts`;
const TASK = { id: "ct-1", siteId: "WH1", binId: BIN, reason: "MANUAL", dueAt: "2026-12-27T09:00:00Z", blind: true, state: "OPEN", raisedAt: "2026-12-26T09:00:00Z" };
const station = { ...STATION, locationCode: BIN };

function at(h: Harness = createHarness(), items: unknown[] = [TASK]) {
  seedStation(h.store, { station, occupantId: "worker-42" });
  h.fetchStub.on(LIST, jsonResponse(200, { items }));
  return h;
}
const setup = () => userEvent.setup({ delay: null });
type User = ReturnType<typeof setup>;
async function countBin(user: User, quantity: string) {
  await user.type(await screen.findByLabelText("Scan the bin you are counting"), `${BIN.toLowerCase()}{Enter}`);
  await user.type(await screen.findByLabelText("Units in the bin"), quantity);
  await user.click(screen.getByRole("button", { name: "Record count" }));
}
const answer = (discrepancy: boolean) => jsonResponse(200, { binId: BIN, countedQuantity: 0, systemQuantity: 77, discrepancy });

describe("count screen", () => {
  it("lists the open counts, takes the bin scan, accepts 0 and never shows what the records expect", async () => {
    const h = at();
    h.fetchStub.on(COUNT, answer(true));
    const user = setup();
    renderApp(h, "/counts");
    expect(await screen.findByRole("list", { name: "Bins to count" })).toHaveTextContent(BIN);
    await countBin(user, "0");
    expect(await screen.findByText(`Count of ${BIN} recorded: it differs from the records.`)).toBeInTheDocument();
    expect(h.fetchStub.callsTo(COUNT)[0]?.body).toEqual({ countedQuantity: 0 });
    expect(h.fetchStub.callsTo(COUNT)[0]?.headers["idempotency-key"]).toMatch(/\S{8,}/);
    expect(document.body.textContent).not.toContain("77");
  });

  it("says when the count matches", async () => {
    const h = at();
    h.fetchStub.on(COUNT, answer(false));
    const user = setup();
    renderApp(h, "/counts");
    await countBin(user, "9");
    expect(await screen.findByText(`Count of ${BIN} recorded: it matches.`)).toBeInTheDocument();
  });

  it("refuses a bin with no open count, without a request", async () => {
    const h = at();
    const user = setup();
    renderApp(h, "/counts");
    await user.type(await screen.findByLabelText("Scan the bin you are counting"), "WH1-OTHER{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("No open count for that bin.");
  });

  it("does not take a count while offline", async () => {
    const h = at();
    const user = setup();
    renderApp(h, "/counts");
    await user.type(await screen.findByLabelText("Scan the bin you are counting"), `${BIN}{Enter}`);
    await user.type(screen.getByLabelText("Units in the bin"), "3");
    h.connectivity.setBrowserOnline(false);
    await user.click(screen.getByRole("button", { name: "Record count" }));
    expect(await screen.findByText("You are offline. The count was not sent.")).toBeInTheDocument();
    expect(h.outbox.list()).toHaveLength(0);
  });

  it("a lost answer: saved with its key, the bin is blocked, and the replay is said once", async () => {
    const h = at();
    let lost = true;
    h.fetchStub.on(COUNT, () => (lost ? "network-error" : answer(false)));
    const user = setup();
    renderApp(h, "/counts");
    await countBin(user, "5");
    expect(await screen.findByText("Count saved on this device.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Record count" })).not.toBeInTheDocument();
    const key = h.outbox.list()[0]?.key;
    lost = false;
    await h.services.runner.flush();
    expect(await screen.findAllByText(`Saved count of ${BIN} recorded: it matches.`)).toHaveLength(1);
    expect(h.fetchStub.callsTo(COUNT).at(-1)?.headers["idempotency-key"]).toBe(key);
  });

  it("a refusal is put in plain words and the bin stays open", async () => {
    const h = at();
    h.fetchStub.on(COUNT, problemResponse(404, "bin-not-found", "Bin not found"));
    const user = setup();
    renderApp(h, "/counts");
    await countBin(user, "5");
    expect(await screen.findByRole("alert")).toHaveTextContent("The system does not know this bin.");
    expect(screen.getByLabelText("Units in the bin")).toHaveValue(5);
    expect(screen.getByRole("button", { name: "Record count" })).toBeEnabled();
  });

  it("asks for the site when the station's location names none, and remembers it", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION, occupantId: "worker-42" });
    h.fetchStub.on(LIST, jsonResponse(200, { items: [] }));
    const user = setup();
    renderApp(h, "/counts");
    await user.type(screen.getByLabelText("Site code"), "WH1");
    await user.click(screen.getByRole("button", { name: "Show counts" }));
    expect(await screen.findByText("No bin is waiting to be counted.")).toBeInTheDocument();
    expect(h.store.getItem("wfc.count.v1")).toContain("WH1");
  });

  it("a list that cannot be read says so and can be asked again", async () => {
    const h = at();
    h.fetchStub.on(LIST, "network-error");
    renderApp(h, "/counts");
    expect(await screen.findByText("The list of counts could not be read.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
  });
});
