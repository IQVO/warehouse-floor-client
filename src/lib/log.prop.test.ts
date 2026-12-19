import { describe, expect, vi } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { log, sanitizeForLog } from "./log";
import { fcParams } from "../test/fastCheck";

// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const anything = fc.anything({
  withBigInt: true,
  withDate: true,
  withNullPrototype: true,
  withObjectString: true,
  withMap: true,
  withSet: true,
  withTypedArray: true,
  withSparseArray: true,
});
// eslint-disable-next-line no-control-regex
const forged = fc.stringMatching(/^[a-z]{1,6}[\r\n\u2028\u0085]{1,3}\[floor\] [a-z]{1,6}$/);

describe("log-injection guard (properties)", () => {
  test.prop([fc.string({ unit: "binary", maxLength: 400 })], fcParams())("a string comes out on one line, without control characters, bounded", (s) => {
    const out = sanitizeForLog(s);
    expect(out).not.toMatch(CONTROLS);
    expect(out.length).toBeLessThanOrEqual(203);
  });
  test.prop([fc.string({ minLength: 201, maxLength: 600 })], fcParams())("a long value is cut at 200 characters and marked", (s) => {
    // eslint-disable-next-line no-control-regex
    const flat = s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ");
    expect(sanitizeForLog(s)).toBe(flat.length > 200 ? `${flat.slice(0, 200)}...` : flat);
  });


  test.prop([fc.string({ unit: "binary", maxLength: 200 })], fcParams())("a short string only has its control runs turned into one space", (s) => {
    // eslint-disable-next-line no-control-regex
    expect(sanitizeForLog(s)).toBe(s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " "));
  });

  test.prop([anything], fcParams())("never throws for any value and always yields a one-line string", (v) => {
    const out = sanitizeForLog(v);
    expect(typeof out).toBe("string");
    expect(out).not.toMatch(CONTROLS);
  });

  test.prop([forged], fcParams())("a forged second log line cannot be smuggled through a value", (evil) => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      log.warn("request failed", evil);
      expect(spy).toHaveBeenCalledTimes(1);
      const [line] = spy.mock.calls[0] as [string];
      // eslint-disable-next-line no-control-regex
      expect(line.split(/[\r\n\u2028\u0085]/)).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("sanitizeForLog (reference oracle, mutation gaps)", () => {
  const printable = fc.stringMatching(/^[ -~]{0,40}$/);

  test.prop([printable, printable], fcParams())("an Error is logged as `name: message`", (name, message) => {
    const e = new Error(message);
    e.name = name;
    expect(sanitizeForLog(e)).toBe(`${name}: ${message}`);
  });

  test.prop([fc.dictionary(fc.stringMatching(/^[a-z]{1,6}$/), fc.oneof(printable, fc.integer(), fc.boolean(), fc.constant(null)), { maxKeys: 4 })], fcParams())(
    "a plain object is logged as its JSON, not as [object Object]",
    (o) => {
      const json = JSON.stringify(o);
      expect(sanitizeForLog(o)).toBe(json.length > 200 ? `${json.slice(0, 200)}...` : json);
    },
  );

  test.prop([fc.stringMatching(/^[a-z]{200}$/)], fcParams())("exactly 200 characters are kept whole; one more is cut and marked", (s200) => {
    expect(sanitizeForLog(s200)).toBe(s200);
    expect(sanitizeForLog(`${s200}z`)).toBe(`${s200}...`);
  });

  test.prop([fc.constantFrom("info" as const, "warn" as const, "error" as const), printable, fc.array(fc.oneof(printable, fc.integer()), { maxLength: 3 })], fcParams())(
    "log.<level> writes one `[floor] message value...` line to console.<level>, values joined by one space",
    (level, message, values) => {
      const spy = vi.spyOn(console, level).mockImplementation(() => undefined);
      try {
        log[level](message, ...values);
        expect(spy).toHaveBeenCalledTimes(1);
        expect(spy).toHaveBeenCalledWith(`[floor] ${[message, ...values.map(String)].join(" ")}`);
      } finally {
        spy.mockRestore();
      }
    },
  );
});
