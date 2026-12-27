import { describe, expect, it } from "vitest";
import { readUnitCode, siteFromLocation, UNIT_CODE } from "./unitScan";

describe("readUnitCode", () => {
  it("refuses a GS1 element string (AIs in one label) as a product or carton barcode, never as a unit", () => {
    const read = readUnitCode("]C10100012345678905");
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.message).toMatch(/product or carton barcode/);
  });


  it.each(["RT-01", "PJ-01", "cart.7", "A", "tote_cart-12", "R1234567890123456789012345678901"])("%s is a unit code, used verbatim", (code) => {
    expect(readUnitCode(code)).toEqual({ ok: true, code });
  });

  it("drops scanner noise around the code", () => {
    expect(readUnitCode("  RT-01\r\n")).toEqual({ ok: true, code: "RT-01" });
  });

  it.each([
    ["", /empty or too long/],
    ["   ", /empty or too long/],
    ["00012345678905", /product or carton barcode/],
    ["340123450000000017", /product or carton barcode/],
    ["]Z9RT-01", /could not be read/],
    ["-RT-01", /does not look like an equipment label/],
    ["RT 01", /does not look like an equipment label/],
    ["RT/01", /does not look like an equipment label/],
    ["R12345678901234567890123456789012", /does not look like an equipment label/],
  ])("refuses %j in words that say what to scan", (raw, message) => {
    const read = readUnitCode(raw);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.message).toMatch(message);
  });

  it("accepts exactly what the producer's UnitCode pattern accepts (1 to 32 characters)", () => {
    expect(UNIT_CODE.test("a".repeat(32))).toBe(true);
    expect(UNIT_CODE.test("a".repeat(33))).toBe(false);
  });
});

describe("siteFromLocation", () => {
  it.each([
    ["WH1-STOR-AMB-A07-01-01-A", "WH1"],
    [" WH2-PACK-04 ", "WH2"],
    ["WH1-", "WH1"],
    ["WH1 -STOR", "WH1"],
  ])("%j is at %s", (code, site) => {
    expect(siteFromLocation(code)).toBe(site);
  });

  it.each([[undefined], [null], [""], ["STATION"], ["-A-B"], ["  "]])("%j names no site", (code) => {
    expect(siteFromLocation(code)).toBeNull();
  });
});
