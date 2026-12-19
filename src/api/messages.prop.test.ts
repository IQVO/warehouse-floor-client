import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { describeProblem, describeQueued, describeUnsent, type Message } from "./problemMessages";
import { describeReceivingProblem, describeFinding, findingFacts, FINDING_KINDS } from "./receivingMessages";
import { describeYardProblem, describeYardFailure, YARD_PROBLEM_CODES } from "./yardMessages";
import { CARTON_DISCREPANCY_KINDS } from "./inboundReceiving";
import type { Problem } from "../lib/problem";
import { fcParams } from "../test/fastCheck";

/** Object.prototype keys: a server-supplied code or kind that collides with them must not read the prototype. */
const PROTO = ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty", "isPrototypeOf", "toLocaleString", "__defineGetter__"];

const code = fc.oneof(fc.constantFrom(...YARD_PROBLEM_CODES), fc.constantFrom(...PROTO), fc.stringMatching(/^[a-z][a-z0-9-]{0,24}$/), fc.string({ unit: "binary", maxLength: 20 }).filter((s) => !s.includes("/")));
const problem: fc.Arbitrary<Problem> = fc.record({
  type: fc.oneof(code.map((c) => `https://errors.example.test/${c}`), fc.constant("about:blank"), fc.string({ maxLength: 30 })),
  title: fc.oneof(fc.string({ unit: "binary", maxLength: 40 }), fc.constantFrom("", " ", ".", "...", " . ", "Conflict.", "Not found")),
  status: fc.integer({ min: 100, max: 599 }),
});

const TONES = ["info", "success", "warning", "danger"];

/**
 * The label of a saved action ("check-in", "trailer move"...) is a constant of this app, echoed verbatim. A label
 * that itself spells a leaked-JS token ("NaN", "undefined") would make `expectSpeakable` blame the copy for the
 * caller's words (prop-fuzz found `"NaN"` at 2000 runs), so the generator leaves those tokens out.
 */
const LEAK = /undefined|\[object|NaN|function /;
const label = fc.string({ maxLength: 20 }).filter((s) => !LEAK.test(s));

/** A message an operator can act on: real words, no leaked JS. */
function expectSpeakable(m: Message): void {
  expect(TONES).toContain(m.tone);
  for (const text of [m.what, m.todo]) {
    expect(typeof text).toBe("string");
    expect(text.trim().replace(/[.\s]/g, "")).not.toBe("");
    expect(text).not.toMatch(LEAK);
  }
}

describe("problem copy (properties)", () => {
  test.prop([problem], fcParams())("describeProblem / describeReceivingProblem / describeYardProblem always give the operator something to read and do", (p) => {
    for (const describe of [describeProblem, describeReceivingProblem, describeYardProblem]) expectSpeakable(describe(p));
  });

  test.prop([problem], fcParams())("the context tables only ever add copy: an unknown code falls back to the shared words, identically", (p) => {
    if (!YARD_PROBLEM_CODES.some((c) => p.type.endsWith(`/${c}`))) {
      expect(describeYardProblem(p)).toEqual(describeProblem(p));
      expect(describeReceivingProblem(p)).toEqual(describeProblem(p));
    }
  });

  test.prop([fc.string({ maxLength: 30 }), fc.constantFrom("offline" as const, "unreachable" as const, "unavailable" as const)], fcParams())(
    "queued / unsent copy names what was saved and never claims it was done",
    (label, reason) => {
      const q = describeQueued(label, reason);
      expect(q.what).toContain(label);
      expect(q.what).toMatch(/saved on this device/);
      expect(q.tone).toBe("warning");
      expect(describeUnsent(label, reason).what).toContain(label);
    },
  );

  test.prop([fc.constantFrom("queued" as const, "unsent" as const), fc.constantFrom("offline" as const, "unreachable" as const, "unavailable" as const), label], fcParams())(
    "a yard failure is never silent unless the command was a success",
    (state, reason, label) => {
      const m = describeYardFailure({ state, reason, key: "k" } as never, label);
      expect(m).not.toBeNull();
      expectSpeakable(m as Message);
      expect(describeYardFailure({ state: "done", status: 200, data: undefined, serverTime: undefined }, label)).toBeNull();
    },
  );
});

describe("finding copy (properties)", () => {
  const kind = fc.oneof(fc.constantFrom(...CARTON_DISCREPANCY_KINDS), fc.constantFrom(...PROTO), fc.string({ unit: "binary", maxLength: 20 }));

  test.prop([kind, fc.option(fc.string({ maxLength: 20 }), { nil: undefined }), fc.option(fc.string({ maxLength: 20 }), { nil: undefined }), fc.option(fc.string({ maxLength: 20 }), { nil: undefined })], fcParams())(
    "every finding kind, known or not, has a title, a tone, a todo and a booked flag",
    (k, sscc, expected, actual) => {
      const copy = describeFinding({ kind: k, ...(sscc === undefined ? {} : { sscc }), ...(expected === undefined ? {} : { expected }), ...(actual === undefined ? {} : { actual }) });
      expect(typeof copy.title).toBe("string");
      expect(copy.title).not.toBe("");
      expect(typeof copy.booked).toBe("boolean");
      expectSpeakable({ tone: copy.tone, what: copy.title, todo: copy.todo });
    },
  );

  test("the build has copy for every kind of the OpenAPI enum", () => {
    expect([...FINDING_KINDS].sort()).toEqual([...CARTON_DISCREPANCY_KINDS].sort());
  });

  test.prop([fc.option(fc.string({ maxLength: 12 }), { nil: undefined }), fc.option(fc.string({ maxLength: 12 }), { nil: undefined }), fc.option(fc.string({ maxLength: 12 }), { nil: undefined })], fcParams())(
    "findingFacts lists exactly the facts the service sent, verbatim and in a fixed order",
    (sscc, expected, actual) => {
      const facts = findingFacts({ kind: "UnexpectedCarton", ...(sscc === undefined ? {} : { sscc }), ...(expected === undefined ? {} : { expected }), ...(actual === undefined ? {} : { actual }) });
      expect(facts).toEqual([...(sscc === undefined ? [] : [`Carton ${sscc}`]), ...(expected === undefined ? [] : [`Expected: ${expected}`]), ...(actual === undefined ? [] : [`Found: ${actual}`])]);
    },
  );
});
