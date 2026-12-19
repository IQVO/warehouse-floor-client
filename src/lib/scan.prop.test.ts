import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { MAX_SCAN_LENGTH, createScanDeduper, normalizeScan } from "./scan";
import { fcParams } from "../test/fastCheck";

// eslint-disable-next-line no-control-regex
const CONTROLS_EXCEPT_GS = /[\u0000-\u001c\u001e-\u001f\u007f-\u009f\u2028\u2029]/;
const anyText = fc.string({ unit: "binary", maxLength: 300 });
/** What a wedge may add around a scan: CR, LF, TAB, spaces, NUL. */
// eslint-disable-next-line no-control-regex
const decoration = fc.stringMatching(/^[\r\n\t \u0000]{0,4}$/);
/** A barcode body: printable ASCII with no space at the edges, short enough to pass. */
const body = fc.stringMatching(/^[\u0021-\u007e]([\u0020-\u007e]{0,60}[\u0021-\u007e])?$/);

describe("normalizeScan (properties)", () => {
  test.prop([anyText], fcParams())("never returns a control character (GS aside), more than 128 chars or edge whitespace", (raw) => {
    const out = normalizeScan(raw);
    expect(out).not.toMatch(CONTROLS_EXCEPT_GS);
    expect(out.length).toBeLessThanOrEqual(MAX_SCAN_LENGTH);
    expect(out).toBe(out.trim());
  });

  test.prop([anyText], fcParams())("is idempotent", (raw) => {
    const once = normalizeScan(raw);
    expect(normalizeScan(once)).toBe(once);
  });

  test.prop([decoration, body, decoration], fcParams())("scanner prefix/suffix noise does not change the token", (pre, token, post) => {
    expect(normalizeScan(`${pre}${token}${post}`)).toBe(token);
  });

  test.prop(
    [fc.string({ minLength: 129, maxLength: 200 }).filter((s) => !CONTROLS_EXCEPT_GS.test(s) && s.trim().length > MAX_SCAN_LENGTH)],
    fcParams(),
  )("refuses an oversized blob instead of truncating it", (blob) => {
    expect(normalizeScan(blob)).toBe("");
  });

  test.prop([fc.stringMatching(/^[\u0021-\u007e]{128}$/)], fcParams())("the limit is exact: 128 characters pass untouched, one more is refused", (s128) => {
    expect(normalizeScan(s128)).toBe(s128);
    expect(normalizeScan(`${s128}x`)).toBe("");
  });

  test.prop([body], fcParams())("keeps GS inside a GS1-128 string", (token) => {
    const s = `${token}\u001d${token}`;
    expect(normalizeScan(s)).toBe(s.length <= MAX_SCAN_LENGTH ? s : "");
  });
});

describe("createScanDeduper (model-based)", () => {
  // Model: a scan is a duplicate iff it equals the previous scan and arrived less than windowMs after it.
  const step = fc.record({ value: fc.constantFrom("A", "B", "C"), dt: fc.integer({ min: 0, max: 900 }), reset: fc.boolean() });
  test.prop([fc.integer({ min: 1, max: 1000 }), fc.array(step, { maxLength: 40 })], fcParams())(
    "agrees with the reference model for any scan sequence",
    (windowMs, steps) => {
      let clock = 0;
      const dedupe = createScanDeduper(windowMs, () => clock);
      let last: { value: string; at: number } | null = null;
      for (const s of steps) {
        clock += s.dt;
        if (s.reset) {
          dedupe.reset();
          last = null;
        }
        const expected = !(last !== null && last.value === s.value && clock - last.at < windowMs);
        expect(dedupe.accept(s.value)).toBe(expected);
        last = { value: s.value, at: clock };
      }
    },
  );

  test.prop([fc.string(), fc.integer({ min: 1, max: 1000 })], fcParams())("the first scan and a different value always pass", (v, windowMs) => {
    const dedupe = createScanDeduper(windowMs, () => 0);
    expect(dedupe.accept(v)).toBe(true);
    expect(dedupe.accept(`${v}x`)).toBe(true);
  });
});
