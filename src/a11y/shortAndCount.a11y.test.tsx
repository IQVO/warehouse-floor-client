import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, vi } from "vitest";
import { jsonResponse } from "../test/fetchStub";
import { expectFloorAccessible } from "../test/a11y";
import { createHarness, PICK_TASK, renderApp, seedStation, STATION } from "../test/renderApp";

vi.setConfig({ testTimeout: 30_000 });

const BIN = "WH1-STOR-AMB-A01-01-01-A";

describe("accessibility: short pick and counts", () => {
  it("the short pick form", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION, occupantId: "worker-42", held: { task: PICK_TASK, leaseDurationMs: 300_000, leaseExpiresAt: Date.now() + 300_000 } });
    const user = userEvent.setup({ delay: null });
    const { container } = renderApp(h, "/task");
    await user.click(screen.getByRole("button", { name: "Report a short pick" }));
    await expectFloorAccessible(container);
  });

  it("counts: the site prompt, the list and one bin", async () => {
    const h = createHarness();
    seedStation(h.store, { station: STATION, occupantId: "worker-42" });
    h.fetchStub.on(
      "GET /api/inventory-storage/count-tasks?siteId=WH1&state=OPEN&limit=500",
      jsonResponse(200, { items: [{ id: "ct-1", binId: BIN, reason: "MANUAL", dueAt: "2026-12-27T09:00:00Z", blind: true, state: "OPEN" }] }),
    );
    const user = userEvent.setup({ delay: null });
    const { container } = renderApp(h, "/counts");
    await expectFloorAccessible(container);
    await user.type(screen.getByLabelText("Site code"), "WH1{Enter}");
    await screen.findByRole("list", { name: "Bins to count" });
    await expectFloorAccessible(container);
    await user.type(screen.getByLabelText("Scan the bin you are counting"), `${BIN}{Enter}`);
    await screen.findByLabelText("Units in the bin");
    await expectFloorAccessible(container);
  });
});
