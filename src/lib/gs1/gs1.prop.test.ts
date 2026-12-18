import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { GS, computeCheckDigit, hasValidCheckDigit, parseExpiry, parseScan, toPickGtin } from "./index";
import type { ParsedScan } from "./types";
import { fcParams } from "../../test/fastCheck";

const NOW = Date.UTC(2026, 11, 18);
const CURRENT_YEAR = 2026;

const digits = (n: number) => fc.stringMatching(new RegExp(`^[0-9]{${n}}$`));

/** `payload` plus its GS1 mod-10 check digit. */
const withCheck = (payload: string) => `${payload}${computeCheckDigit(payload)}`;

/** A valid GTIN-8/12/13/14 as printed. A 14-digit one may not start with 9 (variable measure). */
const gtinPrinted = fc.constantFrom(8, 12, 13, 14).chain((len) =>
  digits(len - 1)
    .filter((p) => len !== 14 || p[0] !== "9")
    .map(withCheck),
);
const gtin14 = gtinPrinted.map((g) => g.padStart(14, "0"));
const sscc = digits(17).map(withCheck);
const lot = fc.stringMatching(/^[\u0021-\u007e]{1,20}$/);
const yymmdd = fc.tuple(fc.integer({ min: 0, max: 99 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 0, max: 28 })).map(([y, m, d]) => [y, m, d].map((n) => String(n).padStart(2, "0")).join(""));

const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** Garbage that looks like scans: structural characters in random order, as well as plain binary strings. */
const scanish = fc.oneof(
  fc.string({ unit: "binary", maxLength: 160 }),
  fc.array(fc.constantFrom("0", "1", "2", "7", "9", "(", ")", "]", "C", "E", "I", GS, "A", "-", " "), { maxLength: 60 }).map((a) => a.join("")),
  fc.tuple(fc.constantFrom("]C1", "]E0", "]E4", "]I1", "]Z9", ""), fc.constantFrom("00", "01", "02", "10", "17", "37", ""), digits(18), fc.string({ maxLength: 12 })).map((t) => t.join("")),
);

const KINDS = ["SSCC", "GTIN", "GS1_ELEMENTS", "INVALID"];

/** GS1 General Specifications 7.9.1, written the other way round: weights 3,1,3,1... starting at the digit next to the check digit. */
function referenceCheckDigit(payload: string): number {
  const weighted = [...payload].reverse().map((d, i) => Number(d) * (i % 2 === 0 ? 3 : 1));
  const sum = weighted.reduce((a, b) => a + b, 0);
  return Math.ceil(sum / 10) * 10 - sum;
}

describe("check digit (properties)", () => {
  test("published examples: GTIN-13, GTIN-12 (UPC-A), GTIN-8, GTIN-14 and SSCC-18 check digits", () => {
    expect(computeCheckDigit("400638133393")).toBe(1);
    expect(computeCheckDigit("03600029145")).toBe(2);
    expect(computeCheckDigit("9638507")).toBe(4);
    expect(computeCheckDigit("1234567890123")).toBe(1);
    expect(computeCheckDigit("37610425002123456")).toBe(9);
  });

  test.prop([fc.stringMatching(/^[0-9]{1,30}$/)], fcParams())("agrees with an independent implementation of the GS1 algorithm", (payload) => {
    expect(computeCheckDigit(payload)).toBe(referenceCheckDigit(payload));
  });

  test.prop([fc.stringMatching(/^[0-9]{1,30}$/)], fcParams())("appending computeCheckDigit always validates", (payload) => {
    const cd = computeCheckDigit(payload);
    expect(cd).toBeGreaterThanOrEqual(0);
    expect(cd).toBeLessThanOrEqual(9);
    expect(hasValidCheckDigit(withCheck(payload))).toBe(true);
  });

  test.prop([fc.stringMatching(/^[0-9]{2,30}$/), fc.nat(), fc.integer({ min: 1, max: 9 })], fcParams())(
    "any single wrong digit is caught (mod-10 detects every single-digit error)",
    (payload, at, bump) => {
      const good = withCheck(payload);
      const i = at % good.length;
      const wrong = `${good.slice(0, i)}${(Number(good[i]) + bump) % 10}${good.slice(i + 1)}`;
      expect(hasValidCheckDigit(wrong)).toBe(false);
    },
  );

  test.prop([fc.string({ unit: "binary", maxLength: 30 })], fcParams())("never throws and refuses anything that is not all digits", (s) => {
    expect(hasValidCheckDigit(s) && !/^\d{2,}$/.test(s)).toBe(false);
  });
});

describe("parseScan (properties)", () => {
  test.prop([scanish, fc.option(fc.integer({ min: 0, max: 4_102_444_800_000 }), { nil: undefined })], fcParams())(
    "never throws; every result is typed and its numbers carry a valid check digit",
    (raw, now) => {
      const parsed = parseScan(raw, now === undefined ? {} : { now });
      expect(KINDS).toContain(parsed.kind);
      if (parsed.kind === "INVALID") {
        expect(typeof parsed.reason).toBe("string");
        expect(parsed.input.length).toBeLessThanOrEqual(128);
      }
      if (parsed.kind === "GTIN") {
        expect(parsed.gtin).toMatch(/^\d{14}$/);
        expect(hasValidCheckDigit(parsed.gtin)).toBe(true);
        expect(parsed.gtin[0]).not.toBe("9");
      }
      if (parsed.kind === "SSCC") {
        expect(parsed.sscc).toMatch(/^\d{18}$/);
        expect(hasValidCheckDigit(parsed.sscc)).toBe(true);
      }
      if (parsed.kind === "GS1_ELEMENTS") {
        const e = parsed.elements;
        expect(Object.keys(e).length === 1 && (e.sscc !== undefined || e.gtin !== undefined)).toBe(false);
        expect(Object.keys(e).length).toBeGreaterThan(0);
        if (e.contentGtin !== undefined) expect([e.sscc, e.count].every((v) => v !== undefined) && e.gtin === undefined).toBe(true);
        if (e.count !== undefined) expect(e.count).toBeGreaterThanOrEqual(1);
        if (e.lot !== undefined) expect(e.lot).toMatch(/^[\u0021-\u007e]{1,20}$/);
      }
    },
  );

  test.prop([gtinPrinted], fcParams())("a printed GTIN parses to its 14-digit, zero-padded form with the format it was printed in", (printed) => {
    const parsed = parseScan(printed);
    expect(parsed).toEqual({ kind: "GTIN", gtin: printed.padStart(14, "0"), symbology: "NONE", format: `GTIN-${printed.length}` });
  });

  test.prop([gtinPrinted.filter((g) => g.length !== 14), gtin14, sscc], fcParams())("the AIM symbology identifier picks the symbology and changes nothing else", (ean, itf, s) => {
    expect(parseScan(`]E0${ean}`)).toMatchObject({ kind: "GTIN", gtin: ean.padStart(14, "0"), symbology: "EAN" });
    expect(parseScan(`]E4${ean}`)).toMatchObject({ kind: "GTIN", symbology: "EAN" });
    expect(parseScan(`]I1${itf}`)).toMatchObject({ kind: "GTIN", gtin: itf, symbology: "ITF14", format: "GTIN-14" });
    expect(parseScan(`]C100${s}`)).toEqual({ kind: "SSCC", sscc: s, symbology: "GS1_128" });
    expect(parseScan(`]C101${itf}`)).toEqual({ kind: "GTIN", gtin: itf, symbology: "GS1_128", format: "GTIN-14" });
  });

  test.prop([sscc], fcParams())("an SSCC reads the same bare, as AI 00 with the identifier stripped by the wedge, and as AI 00 with it", (s) => {
    expect(parseScan(s)).toEqual({ kind: "SSCC", sscc: s, symbology: "NONE" });
    expect(parseScan(`00${s}`)).toEqual({ kind: "SSCC", sscc: s, symbology: "GS1_128" });
    expect(parseScan(`]C100${s}`)).toEqual({ kind: "SSCC", sscc: s, symbology: "GS1_128" });
    expect(parseScan(`(00)${s}`)).toEqual({ kind: "SSCC", sscc: s, symbology: "GS1_128" });
  });

  test.prop([fc.oneof(gtinPrinted, sscc), fc.nat(), fc.integer({ min: 1, max: 9 }), fc.constantFrom("", "]E0", "]I1", "]C1")], fcParams())(
    "a digit misread anywhere is never accepted as another valid code",
    (printed, at, bump, prefix) => {
      const i = at % printed.length;
      const wrong = `${printed.slice(0, i)}${(Number(printed[i]) + bump) % 10}${printed.slice(i + 1)}`;
      const parsed = parseScan(`${prefix}${wrong}`);
      // The only way a corrupted code may still parse is by changing its length class, never by passing as a valid number.
      if (parsed.kind === "GTIN") expect(parsed.gtin).not.toBe(wrong.padStart(14, "0"));
      if (parsed.kind === "SSCC") expect(parsed.sscc).not.toBe(wrong);
    },
  );
});

describe("GS1-128 element strings (round trip)", () => {
  /** A set of elements that obeys the combination rules (01 xor 02; 02 needs 00 and 37). `expiry` is the six printed digits. */
  type Elements = { sscc?: string; gtin?: string; contentGtin?: string; count?: number; lot?: string; expiry?: string };
  const optional = <T>(a: fc.Arbitrary<T>) => fc.option(a, { nil: undefined });
  const plain = fc.record({ sscc: optional(sscc), gtin: optional(gtin14), count: optional(fc.integer({ min: 1, max: 99_999_999 })), lot: optional(lot), expiry: optional(yymmdd) });
  const content = fc.record({ sscc, contentGtin: gtin14, count: fc.integer({ min: 1, max: 99_999_999 }), lot: optional(lot), expiry: optional(yymmdd) });
  const elementsArb: fc.Arbitrary<Elements> = fc
    .oneof(plain, content)
    .map((e) => Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined)) as Elements)
    .filter((e) => Object.keys(e).length > 0);

  /** Prints the elements in a given AI order: fixed-length ones back to back, variable ones closed by GS unless last. */
  function print(e: Record<string, unknown>, order: readonly string[]): string {
    const parts = order.filter((ai) => e[AI_KEY[ai] as string] !== undefined).map((ai) => ({ ai, v: String(e[AI_KEY[ai] as string]) }));
    return parts.map((p, i) => `${p.ai}${p.v}${(p.ai === "10" || p.ai === "37") && i < parts.length - 1 ? GS : ""}`).join("");
  }
  const AI_KEY: Record<string, string> = { "00": "sscc", "01": "gtin", "02": "contentGtin", "10": "lot", "17": "expiry", "37": "count" };
  const order = fc.shuffledSubarray(["00", "01", "02", "10", "17", "37"], { minLength: 6, maxLength: 6 });

  test.prop([elementsArb, order], fcParams())("print -> ]C1 -> parse gives back the same elements, in any AI order", (raw, ai) => {
    const e: Record<string, unknown> = { ...raw };
    const parsed = parseScan(`]C1${print(e, ai)}`, { now: NOW });
    expectSameElements(parsed, e);
  });

  test.prop([elementsArb, order], fcParams())("the human-readable (01)...(10)... form reads the same as the GS form", (raw) => {
    const e: Record<string, unknown> = { ...raw };
    const brackets = Object.entries(AI_KEY)
      .filter(([, k]) => e[k] !== undefined)
      .map(([ai, k]) => `(${ai})${String(e[k]).replace(/\(/g, "")}`)
      .join("");
    // A lot may not hold "(" in the bracket form: that is the form's own delimiter, so such a lot is not compared here.
    fc.pre(e.lot === undefined || !String(e.lot).includes("("));
    expectSameElements(parseScan(brackets, { now: NOW }), e);
  });

  function expectSameElements(parsed: ParsedScan, e: Record<string, unknown>): void {
    const keys = Object.keys(e).filter((k) => e[k] !== undefined);
    // A lone SSCC or a lone GTIN collapses to its own kind; every other combination (even a lone lot) stays elements.
    if (parsed.kind === "SSCC") {
      expect(keys).toEqual(["sscc"]);
      return void expect(parsed.sscc).toBe(e.sscc);
    }
    if (parsed.kind === "GTIN") {
      expect(keys).toEqual(["gtin"]);
      return void expect(parsed.gtin).toBe(e.gtin);
    }
    if (parsed.kind !== "GS1_ELEMENTS") throw new Error(`expected a valid parse, got ${JSON.stringify(parsed)}`);
    expect(keys.length === 1 && (keys[0] === "sscc" || keys[0] === "gtin")).toBe(false);
    const got = parsed.elements;
    expect(got.sscc).toBe(e.sscc);
    expect(got.gtin).toBe(e.gtin);
    expect(got.contentGtin).toBe(e.contentGtin);
    expect(got.count).toBe(e.count);
    expect(got.lot).toBe(e.lot);
    expect(got.expiry?.raw).toBe(e.expiry);
  }

  test.prop([lot, gtin14], fcParams())("the same AI twice is refused, not silently merged", (l, g) => {
    expect(parseScan(`]C110${l}${GS}10${l}`)).toMatchObject({ kind: "INVALID", reason: "duplicate-ai" });
    expect(parseScan(`]C101${g}01${g}`)).toMatchObject({ kind: "INVALID", reason: "duplicate-ai" });
  });

  test.prop([gtin14, gtin14, sscc, fc.integer({ min: 1, max: 999 })], fcParams())("the 01/02/00/37 combination rules hold", (g1, g2, s, n) => {
    expect(parseScan(`]C101${g1}02${g2}`)).toMatchObject({ kind: "INVALID", reason: "gtin-and-content-gtin" });
    expect(parseScan(`]C102${g2}37${n}`)).toMatchObject({ kind: "INVALID", reason: "content-gtin-requires-sscc" });
    expect(parseScan(`]C100${s}02${g2}`)).toMatchObject({ kind: "INVALID", reason: "content-gtin-requires-count" });
    expect(parseScan(`]C100${s}02${g2}37${n}`)).toMatchObject({ kind: "GS1_ELEMENTS", elements: { sscc: s, contentGtin: g2, count: n } });
  });
});

describe("parseExpiry (properties)", () => {
  test.prop([fc.integer({ min: 0, max: 99 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 0, max: 31 })], fcParams())(
    "is a real calendar date within the GS1 century window, and day 00 means the last day of the month",
    (yy, mm, dd) => {
      const text = [yy, mm, dd].map((n) => String(n).padStart(2, "0")).join("");
      const result = parseExpiry(text, NOW);
      if (result === null) return; // refused: checked against the calendar below
      expect(result.raw).toBe(text);
      const [y, m, d] = result.date.split("-").map(Number) as [number, number, number];
      expect(y % 100).toBe(yy);
      expect(y).toBeGreaterThanOrEqual(CURRENT_YEAR - 49);
      expect(y).toBeLessThanOrEqual(CURRENT_YEAR + 50);
      expect(m).toBe(mm);
      expect(d).toBe(dd === 0 ? lastDay(y, m) : dd);
      expect(result.endOfMonth).toBe(dd === 0);
    },
  );

  test.prop([fc.integer({ min: 0, max: 99 }), fc.integer({ min: 1, max: 12 }), fc.integer({ min: 0, max: 31 })], fcParams())(
    "refuses exactly the days the month does not have",
    (yy, mm, dd) => {
      const text = [yy, mm, dd].map((n) => String(n).padStart(2, "0")).join("");
      const result = parseExpiry(text, NOW);
      // The year the window picks, found independently: the one year in [now-49, now+50] that ends in yy.
      let y = 0;
      for (let c = CURRENT_YEAR - 49; c <= CURRENT_YEAR + 50; c++) if (c % 100 === yy) y = c;
      expect(result === null).toBe(dd > lastDay(y, mm));
    },
  );

  test.prop([fc.string({ unit: "binary", maxLength: 12 }), fc.double({ noNaN: true, min: -8.64e15, max: 8.64e15 })], fcParams())("never throws on any text or clock", (text, now) => {
    expect(() => parseExpiry(text, now)).not.toThrow();
  });

  test.prop([fc.stringMatching(/^[0-9]{6}$/).filter((s) => s.slice(2, 4) === "00" || Number(s.slice(2, 4)) > 12)], fcParams())("a month outside 1-12 is refused", (text) => {
    expect(parseExpiry(text, NOW)).toBeNull();
  });
});

describe("toPickGtin (properties)", () => {
  test.prop([scanish], fcParams())("never throws; ok means the scan carried a GTIN (own AI 01), anything else says why not", (raw) => {
    const parsed = parseScan(raw);
    const picked = toPickGtin(parsed);
    if (picked.ok) {
      expect(picked.gtin).toMatch(/^\d{14}$/);
      const source = parsed.kind === "GTIN" ? parsed.gtin : parsed.kind === "GS1_ELEMENTS" ? parsed.elements.gtin : undefined;
      expect(picked.gtin).toBe(source);
    } else if (parsed.kind === "INVALID") {
      expect(picked.reason).toBe(parsed.reason);
    }
  });
});
