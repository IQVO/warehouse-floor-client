import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { normalizeScan } from "../../lib/scan";
import { computeCheckDigit } from "../../lib/gs1";
import { fcParams } from "../../test/fastCheck";
import { readUnitCode, siteFromLocation, UNIT_CODE } from "./unitScan";

const withCheck = (p: string) => `${p}${computeCheckDigit(p)}`;
const digits = (n: number) => fc.stringMatching(new RegExp(`^[0-9]{${n}}$`));
const unitCode = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/);
// eslint-disable-next-line no-control-regex
const noise = fc.stringMatching(/^[\r\n\t \u0000]{0,3}$/);

describe("readUnitCode (properties)", () => {
  test.prop([fc.string({ unit: "binary", maxLength: 200 })], fcParams())("never throws; an accepted code fits the producer's UnitCode pattern and is exactly the cleaned scan", (raw) => {
    const read = readUnitCode(raw);
    if (read.ok) {
      expect(read.code).toBe(normalizeScan(raw));
      expect(UNIT_CODE.test(read.code)).toBe(true);
    } else {
      expect(read.message).not.toMatch(/undefined|\[object/);
    }
  });

  test.prop([unitCode, noise, noise], fcParams())("a unit code that is not a GS1 label is used verbatim, scanner noise around it dropped", (code, pre, post) => {
    const read = readUnitCode(`${pre}${code}${post}`);
    // A code of only digits can happen to be a GTIN or SSCC: then it is refused, never altered.
    if (read.ok) expect(read.code).toBe(code);
  });

  test.prop([digits(13).map(withCheck).filter((g) => g[0] !== "9"), digits(17).map(withCheck)], fcParams())("a GS1 product or carton barcode is never taken for a unit", (gtin, sscc) => {
    for (const raw of [gtin, `]I1${gtin}`, `(01)${gtin}`, sscc, `]C100${sscc}`, `00${sscc}`]) expect(readUnitCode(raw).ok).toBe(false);
  });

  test.prop([fc.string({ maxLength: 60 })], fcParams())("siteFromLocation never throws and names a first segment that is in the code", (code) => {
    const site = siteFromLocation(code);
    if (site !== null) {
      expect(code).toContain(site);
      expect(site).not.toContain("-");
      expect(site).toBe(site.trim());
    }
  });
});
