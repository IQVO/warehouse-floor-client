import { describe, expect, it } from "vitest";
import { buildShortage, countOf, isProductBarcode } from "./shortRules";

describe("short pick rules", () => {
  it("counts whole numbers from 0 to int32 only", () => {
    expect(countOf("0")).toBe(0);
    expect(countOf(" 12 ")).toBe(12);
    expect(countOf("2147483647")).toBe(2147483647);
    for (const bad of ["", " ", "-1", "1.5", "1e3", "a", "x1", "1x", "2147483648"]) expect(countOf(bad), bad).toBeUndefined();
  });

  it("needs a reason and a quantity, and leaves out an empty bin or SKU", () => {
    expect(buildShortage(null, "1", "", "")).toBeNull();
    expect(buildShortage("DAMAGED", "", "", "")).toBeNull();
    expect(buildShortage("DAMAGED", "1", "", "")).toStrictEqual({ reason: "DAMAGED", pickedQuantity: 1 });
    expect(buildShortage("DAMAGED", "0", "A-1", "SKU-1")).toStrictEqual({ reason: "DAMAGED", pickedQuantity: 0, binId: "A-1", sku: "SKU-1" });
  });

  it("knows a product barcode from a SKU code", () => {
    expect(isProductBarcode("2345600001117")).toBe(true);
    expect(isProductBarcode("SKU-1")).toBe(false);
  });
});
