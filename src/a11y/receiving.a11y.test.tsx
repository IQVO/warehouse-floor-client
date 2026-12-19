import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, vi } from "vitest";
import type { CartonLabel, Receipt, ScanResult } from "../api/inboundReceiving";
import { jsonResponse, problemResponse } from "../test/fetchStub";
import { expectFloorAccessible } from "../test/a11y";
import { createHarness, renderApp } from "../test/renderApp";

vi.setConfig({ testTimeout: 30_000 });

// Receiving: the list of open receipts and the dock screen in every state an operator can reach.

const B = "/api/inbound-receiving";
const RID = "rcpt-1";
const SCANS = `POST ${B}/receipts/${RID}/scans`;
const SSCC = "340123450000000017";
const CASE_GTIN = "13041090004824";
const EACH_GTIN = "03041090004827";

const RECEIPT: Receipt = {
  receiptId: RID,
  asnNumber: "ASN-1001",
  doorCode: "WH1-DOCK-IN-01",
  state: "Open",
  lines: [{ lineNo: 1, sku: "SKU-1", expectedQty: 40, receivedGood: 0, receivedDamaged: 0 }],
  openedAt: "2026-10-24T08:00:00Z",
  discrepancies: [],
  version: 1,
};

function scanResult(over: Partial<ScanResult> = {}): ScanResult {
  return {
    kind: "SSCC",
    accepted: true,
    lines: [{ lineNo: 1, sku: "SKU-1", expectedQty: 40, receivedGood: 20, receivedDamaged: 0 }],
    cartons: [
      {
        lpn: SSCC,
        sscc: SSCC,
        kind: "HOMOGENEOUS_CASE",
        status: "Accepted",
        sealed: true,
        contents: [{ lineNo: 1, sku: "SKU-1", gtin: EACH_GTIN, qty: 20, condition: "Good" }],
      },
    ],
    discrepancies: [],
    version: 2,
    ...over,
  };
}

function wedge(code: string) {
  const input = screen.getByLabelText("Scan now");
  fireEvent.change(input, { target: { value: code } });
  fireEvent.keyDown(input, { key: "Enter" });
}

async function open() {
  const h = createHarness();
  h.fetchStub.on(`GET ${B}/receipts/${RID}`, jsonResponse(200, RECEIPT));
  const view = renderApp(h, `/receiving/${RID}`);
  await screen.findByText("ASN-1001");
  return { h, ...view };
}

describe("accessibility: receiving list", () => {
  it("open receipts as links", async () => {
    const h = createHarness();
    h.fetchStub.on(`GET ${B}/receipts?state=Open&limit=50`, jsonResponse(200, { items: [RECEIPT, { ...RECEIPT, receiptId: "rcpt-2", asnNumber: "ASN-1002" }] }));
    const { container } = renderApp(h, "/receiving");
    await screen.findByRole("link", { name: RID });
    await expectFloorAccessible(container);
  });

  it("no open receipts", async () => {
    const h = createHarness();
    h.fetchStub.on(`GET ${B}/receipts?state=Open&limit=50`, jsonResponse(200, { items: [] }));
    const { container } = renderApp(h, "/receiving");
    await screen.findByText("No receipt is open right now.");
    await expectFloorAccessible(container);
  });

  it("the list cannot be read: an alert", async () => {
    const h = createHarness();
    h.fetchStub.on(`GET ${B}/receipts?state=Open&limit=50`, problemResponse(400, "invalid-cursor", "Invalid cursor"));
    const { container } = renderApp(h, "/receiving");
    await screen.findByRole("alert");
    await expectFloorAccessible(container);
  });
});

describe("accessibility: receiving dock screen", () => {
  it("a receipt just opened: scan input, receipt table, close button", async () => {
    const { container } = await open();
    await expectFloorAccessible(container);
  });

  it("an accepted carton scan: the running table and the carton in the result", async () => {
    const { h, container } = await open();
    h.fetchStub.on(SCANS, jsonResponse(201, scanResult()));
    wedge(`]C100${SSCC}`);
    await screen.findByText(/20 eaches of SKU-1/);
    await expectFloorAccessible(container);
  });

  it("Cases mode (quantity field) and Items mode", async () => {
    const { container } = await open();
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole("button", { name: "Cases" }));
    await screen.findByLabelText("Cases in this scan");
    await expectFloorAccessible(container);
    await user.click(screen.getByRole("button", { name: "Items" }));
    await expectFloorAccessible(container);
  });

  it("the mixed-carton audit panel, opened, with a counted SKU row", async () => {
    const { container } = await open();
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByText("Mixed carton: count what is inside"));
    await user.click(screen.getByRole("button", { name: "Add a SKU" }));
    await screen.findByLabelText("Counted SKU 1");
    await expectFloorAccessible(container);
  });

  it("a refused scan says what to do", async () => {
    const { h, container } = await open();
    h.fetchStub.on(SCANS, jsonResponse(200, scanResult({ accepted: false, cartons: [], discrepancies: [{ kind: "SkuNotOnAsn" }] })));
    wedge(`]C100${SSCC}`);
    await screen.findByRole("alert");
    await expectFloorAccessible(container);
  });

  it("a scan the service refuses with problem+json", async () => {
    const { h, container } = await open();
    h.fetchStub.on(SCANS, problemResponse(409, "receipt-closed", "Receipt is closed"));
    wedge(`]C100${SSCC}`);
    await screen.findByRole("alert");
    await expectFloorAccessible(container);
  });

  it("an unlabelled case: the carton label with its barcode and Print label", async () => {
    const lpn = "LPN-01K8Z3Q5R7T9V1W2X4Y6A8B0CD";
    const label: CartonLabel = { lpn, symbology: "CODE128", humanReadable: lpn, sku: "SKU-1", units: 20, receivedAt: "2026-10-24T08:10:00Z" };
    const { h, container } = await open();
    h.fetchStub.on(
      SCANS,
      jsonResponse(
        201,
        scanResult({
          kind: "CASE_GTIN",
          cartons: [{ lpn, kind: "HOMOGENEOUS_CASE", status: "Accepted", sealed: true, contents: [{ lineNo: 1, sku: "SKU-1", gtin: EACH_GTIN, qty: 20, condition: "Good" }] }],
          discrepancies: [{ kind: "UnlabelledCarton" }],
        }),
      ),
    );
    h.fetchStub.on(`GET ${B}/receipts/${RID}/cartons/${lpn}/label`, jsonResponse(200, label));
    await userEvent.setup({ delay: null }).click(screen.getByRole("button", { name: "Cases" }));
    wedge(CASE_GTIN);
    await screen.findByRole("button", { name: "Print label" });
    await expectFloorAccessible(container);
  });

  it("closing: the confirmation, then the closed receipt with its Short line", async () => {
    const { h, container } = await open();
    const closed: Receipt = {
      ...RECEIPT,
      state: "Closed",
      closedAt: "2026-10-24T09:00:00Z",
      discrepancies: [{ lineNo: 1, sku: "SKU-1", kind: "Short", expectedQty: 40, receivedQty: 20, damagedQty: 0 }],
    };
    h.fetchStub.on(`POST ${B}/receipts/${RID}/closures`, jsonResponse(200, closed));
    const user = userEvent.setup({ delay: null });
    await user.click(screen.getByRole("button", { name: "Close receipt" }));
    await screen.findByRole("button", { name: "Yes, close the receipt" });
    await expectFloorAccessible(container);
    await user.click(screen.getByRole("button", { name: "Yes, close the receipt" }));
    await screen.findByText("The receipt is closed.");
    await expectFloorAccessible(container);
  });

  it("an unknown receipt says so", async () => {
    const h = createHarness();
    h.fetchStub.on(`GET ${B}/receipts/${RID}`, problemResponse(404, "receipt-not-found", "Receipt not found"));
    const { container } = renderApp(h, `/receiving/${RID}`);
    await screen.findByRole("alert");
    await expectFloorAccessible(container);
  });
});
