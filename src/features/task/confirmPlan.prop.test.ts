import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { buildConfirmPlan, scanMatches, type ScanStep } from "./confirmPlan";
import { TASK_TYPES, type Task } from "../../api/fulfillmentExecution";
import { fcParams } from "../../test/fastCheck";

const bin = fc.stringMatching(/^[A-Z]{1,2}-[0-9]{2}-[A-Z][0-9]$/);
const optional = <T>(a: fc.Arbitrary<T>) => fc.option(a, { nil: undefined });

const task: fc.Arbitrary<Task> = fc.record(
  {
    id: fc.stringMatching(/^t-[0-9]{1,5}$/),
    type: fc.oneof(fc.constantFrom(...TASK_TYPES), fc.string({ maxLength: 8 })),
    status: fc.constantFrom("PENDING" as const, "CLAIMED" as const, "COMPLETED" as const),
    orderRef: optional(fc.oneof(fc.constant(""), fc.stringMatching(/^ORD-[0-9]{1,6}$/))),
    relocation: optional(fc.record({ fromBin: optional(bin), toBin: optional(bin), quantity: fc.nat(50) }, { requiredKeys: ["quantity"] }) as unknown as fc.Arbitrary<NonNullable<Task["relocation"]>>),
    replenishment: optional(fc.record({ fromBin: bin, toBin: bin, quantity: fc.integer({ min: 1, max: 50 }) }) as unknown as fc.Arbitrary<NonNullable<Task["replenishment"]>>),
  },
  { requiredKeys: ["id", "type", "status"] },
);

describe("buildConfirmPlan (properties)", () => {
  test.prop([task], fcParams())("never throws; an unsupported plan says why, a supported one has scan steps", (t) => {
    const plan = buildConfirmPlan(t);
    if (!plan.supported) {
      expect(plan.reason.trim()).not.toBe("");
      expect(["PICK", "RELOCATE", "REPLENISH"].includes(t.type) && (t.type === "PICK" || (t.type === "RELOCATE" ? t.relocation !== undefined : t.replenishment !== undefined))).toBe(false);
    } else {
      expect(plan.scans.length).toBeGreaterThan(0);
      expect(new Set(plan.scans.map((s) => s.id)).size).toBe(plan.scans.length);
    }
  });

  test.prop([task], fcParams())("what a plan fixes, the operator must scan exactly (case-insensitively): the expected value always matches itself in any case", (t) => {
    const plan = buildConfirmPlan(t);
    fc.pre(plan.supported);
    if (!plan.supported) return;
    for (const step of plan.scans) {
      if (step.expected === undefined) continue;
      expect(scanMatches(step, step.expected)).toBe(true);
      expect(scanMatches(step, step.expected.toLowerCase())).toBe(true);
      expect(scanMatches(step, step.expected.toUpperCase())).toBe(true);
      expect(scanMatches(step, `${step.expected}x`)).toBe(false);
    }
  });

  test.prop([task, fc.string({ maxLength: 6 }), fc.string({ maxLength: 6 }), fc.option(fc.integer({ min: 0, max: 99 }), { nil: undefined })], fcParams())(
    "toRequest sends only what was scanned or counted: no empty strings, no invented keys",
    (t, from, to, quantity) => {
      const plan = buildConfirmPlan(t);
      fc.pre(plan.supported);
      if (!plan.supported) return;
      const request = plan.toRequest({ fromBin: from, toBin: to }, quantity);
      for (const [k, v] of Object.entries(request)) {
        expect(["quantity", "fromBin", "toBin"]).toContain(k);
        expect(v === "" || v === undefined).toBe(false);
      }
      if (t.type === "PICK") expect(request).toEqual({});
    },
  );

  test.prop([fc.stringMatching(/^[A-Za-z0-9-]{1,10}$/), fc.string({ maxLength: 10 })], fcParams())("a step with no fixed value accepts any scan; a fixed one is symmetric in case", (expected, scanned) => {
    const open: ScanStep = { id: "toBin", label: "x" };
    const fixed: ScanStep = { id: "toBin", label: "x", expected };
    expect(scanMatches(open, scanned)).toBe(true);
    expect(scanMatches(fixed, scanned)).toBe(scanMatches(fixed, scanned.toUpperCase()) && scanned.toLowerCase() === expected.toLowerCase());
  });
});
