import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { parseProblem, problemCode, type Problem } from "./problem";
import { fcParams } from "../test/fastCheck";

const slug = fc.stringMatching(/^[a-z][a-z0-9-]{0,30}$/);
const base = fc.constantFrom("https://errors.fulfillment-execution.warehouse-systems.dev", "https://errors.example.test/a/b", "urn:problem", "about:blank", "/errors");
const problemArb: fc.Arbitrary<Problem> = fc.record(
  {
    type: fc.oneof(base.chain((b) => slug.map((s) => `${b}/${s}`)), fc.string({ unit: "binary", maxLength: 40 })),
    title: fc.string({ unit: "binary", maxLength: 40 }),
    status: fc.integer({ min: 100, max: 599 }),
    detail: fc.string({ maxLength: 40 }),
    instance: fc.string({ maxLength: 40 }),
  },
  { requiredKeys: ["type", "title", "status"] },
);

describe("parseProblem (properties)", () => {
  test.prop([fc.integer({ min: -10, max: 1000 }), fc.string({ maxLength: 20 }), fc.string({ unit: "binary", maxLength: 200 })], fcParams())(
    "never throws and always returns a Problem, whatever the body is",
    (status, statusText, body) => {
      const p = parseProblem(status, statusText, body);
      expect(typeof p.type).toBe("string");
      expect(typeof p.title).toBe("string");
      expect(typeof p.status).toBe("number");
    },
  );

  test.prop([fc.integer({ min: 100, max: 599 }), fc.string({ maxLength: 20 }), fc.jsonValue()], fcParams())("any JSON body yields a Problem; only a {type,title} object keeps its own words", (status, statusText, json) => {
    const p = parseProblem(status, statusText, JSON.stringify(json));
    const isProblem = typeof json === "object" && json !== null && !Array.isArray(json) && typeof json.type === "string" && typeof json.title === "string";
    if (isProblem) expect(p.type).toBe((json as { type: string }).type);
    else expect(p).toEqual({ type: "about:blank", title: statusText || "Unexpected response", status });
  });

  test.prop([problemArb, fc.integer({ min: 100, max: 599 }), fc.string({ maxLength: 10 })], fcParams())("round trip: a serialized problem parses back to itself", (problem, httpStatus, statusText) => {
    expect(parseProblem(httpStatus, statusText, JSON.stringify(problem))).toEqual(problem);
  });

  test.prop([fc.integer({ min: 100, max: 599 }), fc.constantFrom("", "Bad Gateway", "Service Unavailable"), fc.constantFrom("", "<html>502</html>", "upstream connect error", "null", "[]", "42", '"text"')], fcParams())(
    "a gateway's HTML or empty body still has a status and a non-empty title",
    (status, statusText, body) => {
      const p = parseProblem(status, statusText, body);
      expect(p.type).toBe("about:blank");
      expect(p.status).toBe(status);
      expect(p.title).not.toBe("");
    },
  );
});

describe("problemCode (properties)", () => {
  test.prop([base, slug, fc.constantFrom("", "/", "//", "#")], fcParams())("is the last path segment of the type URI, trailing slashes ignored", (b, s, tail) => {
    expect(problemCode({ type: `${b}/${s}${tail}`, title: "t", status: 400 })).toBe(s);
  });

  test.prop([fc.string({ unit: "binary", maxLength: 60 })], fcParams())("never throws and never returns a '/' or '#'", (type) => {
    const code = problemCode({ type, title: "t", status: 400 });
    expect(code).not.toMatch(/[/#]/);
  });
});
