import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { buildScanRequest, MAX_CASES, MODE_KIND, type AuditLine, type Mode } from "./scanToRequest";
import { computeCheckDigit, GS } from "../../lib/gs1";
import { fcParams } from "../../test/fastCheck";

const digits = (n: number) => fc.stringMatching(new RegExp(`^[0-9]{${n}}$`));
const withCheck = (p: string) => `${p}${computeCheckDigit(p)}`;
const gtinPrinted = fc.constantFrom(8, 12, 13, 14).chain((len) =>
  digits(len - 1)
    .filter((p) => len !== 14 || p[0] !== "9")
    .map(withCheck),
);
const sscc = digits(17).map(withCheck);
const lot = fc.stringMatching(/^[A-Z0-9]{1,10}$/);
const modes = fc.constantFrom<Mode>("carton", "case", "each");
const countingModes = fc.constantFrom<Mode>("case", "each");
const audit: fc.Arbitrary<AuditLine[]> = fc.array(fc.record({ sku: fc.string({ maxLength: 8 }), qty: fc.string({ maxLength: 6 }) }), { maxLength: 4 });
const scanish = fc.oneof(
  fc.string({ unit: "binary", maxLength: 100 }),
  fc.array(fc.constantFrom("0", "1", "9", "(", ")", "]", "C", GS, "A"), { maxLength: 40 }).map((a) => a.join("")),
  gtinPrinted,
  sscc,
);

describe("buildScanRequest (properties)", () => {
  test.prop([scanish, modes, fc.oneof(fc.integer({ min: -5, max: 2000 }), fc.double()), audit], fcParams())("never throws and answers ok or a sentence for the operator", (raw, mode, count, lines) => {
    const built = buildScanRequest(raw, mode, count, lines);
    if (built.ok) expect(["SSCC", "CASE_GTIN", "EACH_GTIN"]).toContain(built.request.kind);
    else {
      expect(built.message.trim()).not.toBe("");
      expect(built.message).not.toMatch(/undefined|NaN|\[object/);
    }
  });

  test.prop([gtinPrinted, countingModes, fc.integer({ min: 1, max: MAX_CASES })], fcParams())(
    "a GTIN in case or each mode is sent as the 14-digit id with the count exactly as typed (the client never multiplies)",
    (gtin, mode, count) => {
      expect(buildScanRequest(gtin, mode, count, [])).toEqual({ ok: true, request: { kind: MODE_KIND[mode], id: gtin.padStart(14, "0"), qty: count } });
    },
  );

  test.prop([gtinPrinted, fc.integer({ min: MAX_CASES + 1, max: 100_000 })], fcParams())("more than the cap of cases is refused; the same count of single items is not", (gtin, count) => {
    expect(buildScanRequest(gtin, "case", count, []).ok).toBe(false);
    expect(buildScanRequest(gtin, "each", count, []).ok).toBe(true);
  });

  test.prop([gtinPrinted, countingModes, fc.oneof(fc.integer({ min: -100, max: 0 }), fc.double({ noInteger: true }), fc.constantFrom(Number.NaN, Number.POSITIVE_INFINITY))], fcParams())(
    "a count that is not a whole number of at least 1 is refused",
    (gtin, mode, count) => {
      expect(buildScanRequest(gtin, mode, count, []).ok).toBe(false);
    },
  );

  test.prop([sscc, countingModes, fc.integer({ min: 1, max: 10 })], fcParams())("a carton label in case or each mode is refused, never read as an item", (s, mode, count) => {
    expect(buildScanRequest(s, mode, count, []).ok).toBe(false);
    expect(buildScanRequest(`]C100${s}`, mode, count, []).ok).toBe(false);
  });

  test.prop([gtinPrinted, fc.integer({ min: 1, max: 10 })], fcParams())("an item or case barcode in carton mode is refused", (g, count) => {
    expect(buildScanRequest(g, "carton", count, []).ok).toBe(false);
  });

  test.prop([sscc, fc.integer({ min: 0, max: 9 }), audit], fcParams())("carton mode: the SSCC is the id, no quantity is invented, audit lines are trimmed numbers or a refusal", (s, count, lines) => {
    const built = buildScanRequest(s, "carton", count, lines);
    const counted = lines.filter((l) => l.sku.trim() !== "");
    const bad = counted.some((l) => !/^\d+$/.test(l.qty.trim()));
    expect(built.ok).toBe(!bad);
    if (built.ok) {
      expect(built.request).toMatchObject({ kind: "SSCC", id: s });
      expect("qty" in built.request).toBe(false);
      expect(built.request.countedContents ?? []).toEqual(counted.map((l) => ({ sku: l.sku.trim(), qty: Number(l.qty.trim()) })));
    }
  });

  test.prop([gtinPrinted.map((g) => g.padStart(14, "0")), lot, fc.integer({ min: 1, max: 12 }), fc.integer({ min: 1, max: 28 }), countingModes, fc.integer({ min: 1, max: 5 })], fcParams())(
    "a GS1-128 label's lot and expiry travel with the GTIN, expiry as an ISO date",
    (gtin14, l, mm, dd, mode, count) => {
      const expiry = `30${String(mm).padStart(2, "0")}${String(dd).padStart(2, "0")}`;
      const built = buildScanRequest(`]C101${gtin14}10${l}${GS}17${expiry}`, mode, count, []);
      expect(built).toMatchObject({ ok: true, request: { id: gtin14, qty: count, lot: l } });
      if (built.ok) expect(built.request.expiry).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    },
  );
});
