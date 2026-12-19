import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { readYardCode } from "./yardScan";
import { normalizeScan } from "../../lib/scan";
import { computeCheckDigit, GS } from "../../lib/gs1";
import { fcParams } from "../../test/fastCheck";

const withCheck = (p: string) => `${p}${computeCheckDigit(p)}`;
const digits = (n: number) => fc.stringMatching(new RegExp(`^[0-9]{${n}}$`));
const whats = fc.constantFrom("location" as const, "unit" as const);
// eslint-disable-next-line no-control-regex
const noise = fc.stringMatching(/^[\r\n\t \u0000]{0,3}$/);
const doorCode = fc.stringMatching(/^[A-Z]{2,4}[0-9]-[A-Z]{3,5}-[A-Z]{2}-[0-9]{2}$/);
const unitNumber = fc.stringMatching(/^[A-Z]{4} ?[0-9]{6}[0-9A-Z]?$/);

describe("readYardCode (properties)", () => {
  test.prop([fc.string({ unit: "binary", maxLength: 200 }), whats], fcParams())("never throws; an accepted code is printable ASCII, within the API's length, and exactly the cleaned scan", (raw, what) => {
    const read = readYardCode(raw, what);
    if (read.ok) {
      expect(read.code).toBe(normalizeScan(raw));
      expect(read.code).toMatch(/^[\u0020-\u007e]+$/);
      expect(read.code.length).toBeLessThanOrEqual(what === "location" ? 128 : 64);
    } else {
      expect(read.message).not.toMatch(/undefined|\[object/);
    }
  });

  test.prop([fc.oneof(doorCode, unitNumber), whats, noise, noise], fcParams())("a facility-layout location code or a painted unit number is used verbatim, scanner noise around it dropped", (code, what, pre, post) => {
    expect(readYardCode(`${pre}${code}${post}`, what)).toEqual({ ok: true, code });
  });

  const gtin14 = digits(13).map(withCheck).filter((g) => g[0] !== "9");
  const sscc = digits(17).map(withCheck);

  test.prop([gtin14, sscc, whats], fcParams())("a GS1 product or carton barcode is never taken for a door, spot or unit", (gtin, s, what) => {
    for (const raw of [gtin, `]I1${gtin}`, `]C101${gtin}`, `(01)${gtin}`, s, `]C100${s}`, `00${s}`]) expect(readYardCode(raw, what).ok).toBe(false);
  });

  test.prop([fc.stringMatching(/^[A-Z-]{65,128}$/)], fcParams())("the API's limits are exact: a unit number holds 64 characters, a location code 128", (long) => {
    expect(readYardCode(long, "unit").ok).toBe(false);
    expect(readYardCode(long.slice(0, 64), "unit")).toEqual({ ok: true, code: long.slice(0, 64) });
    expect(readYardCode(long, "location")).toEqual({ ok: true, code: long });
  });

  test.prop([fc.stringMatching(/^[A-Z0-9-]{1,20}$/), whats], fcParams())("is idempotent: reading an accepted code again gives the same code", (code, what) => {
    const first = readYardCode(code, what);
    fc.pre(first.ok);
    if (first.ok) expect(readYardCode(first.code, what)).toEqual(first);
  });

  test.prop([fc.stringMatching(/^[A-Z0-9]{1,20}$/), fc.constantFrom("]Z9", "]A0", "]d2"), whats], fcParams())("an unknown symbology prefix is refused", (code, prefix, what) => {
    expect(readYardCode(`${prefix}${code}`, what).ok).toBe(false);
  });

  // eslint-disable-next-line no-control-regex
  test.prop([fc.string({ minLength: 129, maxLength: 200 }).filter((s) => !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(s) && s.trim().length > 128), whats], fcParams())("an oversized blob is refused", (blob, what) => {
    expect(readYardCode(blob, what).ok).toBe(false);
    expect(readYardCode(`${blob}${GS}`, what).ok).toBe(false);
  });
});
