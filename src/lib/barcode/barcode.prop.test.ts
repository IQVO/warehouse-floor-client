import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { barRuns, encodeCode128B, encodeGs1128Sscc, formatSsccHumanReadable, labelBarcodeFor, patternModules, QUIET_ZONE_MODULES, code128Checksum } from "./index";
import { computeCheckDigit, parseScan } from "../gs1";
import { decodeModules } from "../../test/code128Reference";
import { fcParams } from "../../test/fastCheck";

const sscc = fc.stringMatching(/^[0-9]{17}$/).map((p) => `${p}${computeCheckDigit(p)}`);
const lpn = fc.stringMatching(/^[\u0021-\u007e]{1,59}$/).map((t) => `LPN-${t}`);
const printableB = fc.stringMatching(/^[\u0020-\u007e]{1,40}$/);

/** Bar/space run lengths of a module string, starting with the bar. */
function runs(modules: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < modules.length; ) {
    let j = i;
    while (j < modules.length && modules[j] === modules[i]) j++;
    out.push(j - i);
    i = j;
  }
  return out;
}

describe("print -> decode -> parseScan (what a scanner does)", () => {
  test.prop([sscc], fcParams())("an SSCC label decodes as GS1-128 and parses back to the same SSCC, with or without the identifier", (s) => {
    const label = labelBarcodeFor(s);
    expect(label?.symbol.kind).toBe("GS1_128");
    const decoded = decodeModules((label as NonNullable<typeof label>).symbol.modules);
    expect(decoded.gs1).toBe(true);
    expect(decoded.text).toBe(`00${s}`);
    expect(parseScan(`]C1${decoded.text}`)).toEqual({ kind: "SSCC", sscc: s, symbology: "GS1_128" });
    expect(parseScan(decoded.text)).toEqual({ kind: "SSCC", sscc: s, symbology: "GS1_128" });
    expect(label?.humanReadable.replace(/\D/g, "")).toBe(`00${s}`);
    expect(formatSsccHumanReadable(s)).toBe(label?.humanReadable);
  });

  test.prop([lpn], fcParams())("an LPN label decodes (set B) to exactly the license plate", (id) => {
    const label = labelBarcodeFor(id);
    expect(label?.symbol.kind).toBe("CODE128B");
    const decoded = decodeModules((label as NonNullable<typeof label>).symbol.modules);
    expect(decoded.gs1).toBe(false);
    expect(decoded.text).toBe(id);
    expect(label?.humanReadable).toBe(id);
  });

  test.prop([fc.string({ unit: "binary", maxLength: 80 })], fcParams())("labelBarcodeFor never throws; it prints only what it can encode and a scanner can read back", (text) => {
    const label = labelBarcodeFor(text);
    if (label === null) return;
    const decoded = decodeModules(label.symbol.modules);
    expect(decoded.text).toBe(label.symbol.data);
    expect(label.symbol.data === text || label.symbol.data === `00${text}`).toBe(true);
  });

  test.prop([sscc, fc.nat(), fc.integer({ min: 1, max: 9 })], fcParams())("an 18-digit number with a wrong check digit is never printed", (s, at, bump) => {
    const i = at % 18;
    const wrong = `${s.slice(0, i)}${(Number(s[i]) + bump) % 10}${s.slice(i + 1)}`;
    expect(labelBarcodeFor(wrong)).toBeNull();
    expect(() => encodeGs1128Sscc(wrong)).toThrow(RangeError);
  });
});

describe("Code 128 encoder (properties)", () => {
  // eslint-disable-next-line no-control-regex
  test.prop([fc.oneof(fc.string({ unit: "binary", maxLength: 40 }), fc.stringMatching(/^[\u001f-\u0080]{1,12}$/))], fcParams())("set B encodes exactly the printable-ASCII, non-empty strings and throws a RangeError for the rest", (text) => {
    const encodable = text !== "" && /^[\u0020-\u007e]+$/.test(text);
    if (encodable) expect(decodeModules(encodeCode128B(text).modules).text).toBe(text);
    else expect(() => encodeCode128B(text)).toThrow(RangeError);
  });

  test.prop([printableB], fcParams())("the symbol is whole: 11 modules per character, 13 for the stop, a valid check character, bars at both ends", (text) => {
    const sym = encodeCode128B(text);
    expect(sym.modules).toMatch(/^[01]+$/);
    expect(sym.modules.length).toBe(11 * sym.codes.length + 13);
    expect(sym.checksum).toBe(code128Checksum(sym.codes.slice(0, -1)));
    expect(sym.codes.at(-1)).toBe(sym.checksum);
    expect(sym.modules.startsWith("11")).toBe(true);
    expect(sym.modules.endsWith("11")).toBe(true);
    expect(sym.codes).toHaveLength(text.length + 2); // start + data + check
  });

  test.prop([fc.integer({ min: 0, max: 105 })], fcParams())("every symbol character is 11 modules: 3 bars and 3 spaces, bar first and space last", (code) => {
    const m = patternModules(code);
    expect(m).toHaveLength(11);
    expect(m[0]).toBe("1");
    expect(m.at(-1)).toBe("0");
    expect(runs(m)).toHaveLength(6);
  });

  test.prop([fc.integer({ min: 107, max: 400 }).chain((n) => fc.constantFrom(n, -n))], fcParams())("a code outside 0..106 is a RangeError, not a silent blank", (code) => {
    expect(() => patternModules(code)).toThrow(RangeError);
  });

  test.prop([printableB, printableB], fcParams())("changing any character changes the check character or the bars (no two texts print alike)", (a, b) => {
    fc.pre(a !== b);
    expect(encodeCode128B(a).modules).not.toBe(encodeCode128B(b).modules);
  });
});

describe("barRuns (properties)", () => {
  test.prop([fc.oneof(sscc.map(encodeGs1128Sscc), printableB.map(encodeCode128B))], fcParams())(
    "the bars redraw the symbol exactly: ordered, separated by a space, inside the quiet zones",
    (symbol) => {
      const { bars, totalModules } = barRuns(symbol);
      expect(totalModules).toBe(symbol.modules.length + 2 * QUIET_ZONE_MODULES);
      const canvas = Array.from({ length: totalModules }, () => "0");
      let previousEnd = -1;
      for (const bar of bars) {
        expect(bar.width).toBeGreaterThanOrEqual(1);
        expect(bar.x).toBeGreaterThan(previousEnd); // strictly after: at least one space between bars
        previousEnd = bar.x + bar.width;
        expect(bar.x).toBeGreaterThanOrEqual(QUIET_ZONE_MODULES);
        expect(previousEnd).toBeLessThanOrEqual(totalModules - QUIET_ZONE_MODULES);
        for (let i = bar.x; i < previousEnd; i++) canvas[i] = "1";
      }
      expect(canvas.join("")).toBe(`${"0".repeat(QUIET_ZONE_MODULES)}${symbol.modules}${"0".repeat(QUIET_ZONE_MODULES)}`);
    },
  );
});
