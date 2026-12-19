import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { formatCountdown } from "./format";
import { fcParams } from "../test/fastCheck";

/** Back from "m:ss" to whole seconds. */
function seconds(text: string): number {
  const [m, s] = text.split(":");
  return Number(m) * 60 + Number(s);
}

describe("formatCountdown (properties)", () => {
  test.prop([fc.integer({ min: -1_000_000, max: 100_000_000 })], fcParams())("is m:ss with two-digit seconds below 60", (ms) => {
    expect(formatCountdown(ms)).toMatch(/^\d+:[0-5]\d$/);
  });

  test.prop([fc.integer({ min: -1_000_000, max: 100_000_000 })], fcParams())(
    "parses back to the remaining time rounded UP to a whole second, never below zero",
    (ms) => {
      expect(seconds(formatCountdown(ms))).toBe(Math.max(0, Math.ceil(ms / 1000)));
    },
  );

  test.prop([fc.integer({ min: 0, max: 100_000_000 }), fc.integer({ min: 0, max: 100_000_000 })], fcParams())(
    "never shows more time for a smaller remainder (monotone)",
    (a, b) => {
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      expect(seconds(formatCountdown(lo))).toBeLessThanOrEqual(seconds(formatCountdown(hi)));
    },
  );

  test.prop([fc.integer({ min: -1_000_000, max: 0 })], fcParams())("an expired lease reads 0:00", (ms) => {
    expect(formatCountdown(ms)).toBe("0:00");
  });
});
