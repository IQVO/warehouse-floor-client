import { expect } from "vitest";
import type { fc } from "@fast-check/vitest";
import { fcRuns } from "./fastCheck";

/**
 * Generator coverage for model-based tests (fleet standard, section 2.6: "test your generators"). Counts which
 * commands ran and which states were reached across every run of a property, then asserts each label at least once.
 * fast-check's `fc.statistics` only prints; this fails the test instead.
 */
export function modelCoverage() {
  const seen = new Map<string, number>();
  const note = (label: string): void => {
    seen.set(label, (seen.get(label) ?? 0) + 1);
  };
  return {
    note,
    /** Wraps every command of an arbitrary so that running it notes `cmd: <name>`. */
    counted<M extends object, R>(name: string, arb: fc.Arbitrary<fc.Command<M, R>>): fc.Arbitrary<fc.Command<M, R>> {
      return arb.map((cmd) => ({
        check: (m: Readonly<M>) => cmd.check(m),
        run: (m: M, r: R) => {
          note(`cmd: ${name}`);
          cmd.run(m, r);
        },
        toString: () => cmd.toString(),
      }));
    },
    /** Every label reached at least once. Skipped below 100 runs (a FC_SEED replay of one counterexample). */
    expectReached(labels: readonly string[]): void {
      if (fcRuns() < 100) return;
      expect(labels.filter((l) => (seen.get(l) ?? 0) === 0)).toEqual([]);
    },
  };
}
