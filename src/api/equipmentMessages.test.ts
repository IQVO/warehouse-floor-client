import { describe, expect, it } from "vitest";
import { ANSWERS, OUT_OF_SERVICE_REASONS, SESSION_END_REASONS, UNIT_STATUSES } from "./equipmentManagement";
import {
  EQUIPMENT_PROBLEM_CODES, answerText, describeEquipmentProblem, describeEquipmentReadFailure, describeNotSent, endedSessionText, outOfServiceText, unitStatusText,
} from "./equipmentMessages";
import { PROBLEM_CODES } from "./problemMessages";
import { problemCode, type Problem } from "../lib/problem";

const T = "https://errors.equipment-management.warehouse-systems.dev";
const eq = (slug: string, status = 409): Problem => ({ type: `${T}/${slug}`, title: "Service title", status, detail: "usecases: raw engineer wording" });

describe("equipment problem copy", () => {
  /**
   * Every slug equipment-management's OpenAPI (origin/develop) names for the calls these screens make: the unit,
   * type, checklist and session reads, sign-on, the inspection, the defect report and sign-off. A slug the service
   * adds to one of those calls goes here first: this list failing is how a missing copy is caught (the contract test
   * checks each name against the producer's spec). Left out on purpose: the slugs of commands this client never sends
   * (defining types, publishing checklists, the site policy, returning a unit to service, charging).
   */
  const SLUGS = [
    "not-found", "type-not-found", "unit-out-of-service", "unit-in-use", "unit-not-available", "inspection-required", "inspection-not-required",
    "template-version-stale", "associate-already-signed-on", "licence-missing", "licence-expired", "licence-not-yet-valid", "illegal-transition",
    "required-item-unanswered", "unknown-item", "not-applicable-not-allowed", "invalid-answer", "invalid-associate-id", "invalid-station-id",
    "invalid-inspection", "invalid-reason-code", "malformed-request-body", "unknown-query-parameter", "invalid-query-parameter",
    "invalid-path-parameter", "invalid-query", "payload-too-large", "unsupported-media-type", "idempotency-key-required", "idempotency-key-invalid",
    "idempotency-key-reused", "temporarily-unavailable", "internal-error",
  ];

  it("has operator wording for each, with no engineer text, code or status", () => {
    for (const slug of SLUGS) {
      // The idempotency and internal-error slugs are the shared table's, which this one falls back to.
      expect([...EQUIPMENT_PROBLEM_CODES, ...PROBLEM_CODES], slug).toContain(slug);
      const m = describeEquipmentProblem(eq(slug));
      expect(m.what.length, slug).toBeGreaterThan(10);
      expect(m.todo.length, slug).toBeGreaterThan(5);
      expect(`${m.what} ${m.todo}`, slug).not.toMatch(/usecases|raw engineer|\{|409|422|slug|Service title/);
    }
  });

  it.each<[string, RegExp, RegExp]>([
    ["unit-in-use", /another operator has this unit/i, /choose another unit/i],
    ["unit-out-of-service", /out of service/i, /choose another unit/i],
    ["unit-not-available", /not available/i, /choose another unit/i],
    ["inspection-required", /pre-use check/i, /checklist/i],
    ["template-version-stale", /checklist changed/i, /answer it again/i],
    ["associate-already-signed-on", /already signed on to (a|another) unit/i, /sign off/i],
    ["licence-missing", /licence/i, /your lead/i],
    ["licence-expired", /licence/i, /your lead/i],
    ["licence-not-yet-valid", /licence/i, /your lead/i],
    ["required-item-unanswered", /every item/i, /answer/i],
  ])("%s says what happened and what to do, not the generic fallback", (slug, what, todo) => {
    const m = describeEquipmentProblem(eq(slug));
    expect(m.what).toMatch(what);
    expect(m.todo).toMatch(todo);
    expect(m.what).not.toContain("Service title");
  });

  it("a slug this build does not know falls back to the service's own category title", () => {
    expect(describeEquipmentProblem(eq("a-slug-this-build-does-not-know", 422)).what).toBe("Service title.");
  });

  it("a gateway 404 or 405 (Kong has no route yet) says equipment is not set up here, not that the floor service is down", () => {
    for (const status of [404, 405]) {
      const m = describeEquipmentProblem({ type: "about:blank", title: "Not Found", status });
      expect(m.what).toMatch(/equipment sign-on is not set up here/i);
      expect(m.todo).toMatch(/your lead/i);
    }
    expect(describeEquipmentProblem({ type: "about:blank", title: "Bad Gateway", status: 502 }).what).toMatch(/not answering/);
  });

  it("falls back to the shared table for a slug it does not own", () => {
    expect(describeEquipmentProblem({ type: "https://x/task-not-claimed", title: "t", status: 409 }).what).toMatch(/no longer hold this task/);
  });

  it("never reads Object.prototype for a code the server sent", () => {
    const generic = describeEquipmentProblem(eq("a-slug-this-build-does-not-know", 422));
    for (const word of ["constructor", "toString", "__proto__", "hasOwnProperty"]) expect(describeEquipmentProblem(eq(word, 422)), word).toEqual(generic);
    expect(problemCode(eq("unit-in-use"))).toBe("unit-in-use");
  });
});

describe("words for the producer's closed lists", () => {
  it("every unit status, out-of-service reason, answer and end reason has words, and an unknown one does not break", () => {
    for (const status of UNIT_STATUSES) expect(unitStatusText(status), status).not.toBe("");
    for (const reason of OUT_OF_SERVICE_REASONS) expect(outOfServiceText(reason), reason).toMatch(/^[a-z]/);
    for (const answer of ANSWERS) expect(answerText(answer), answer).toMatch(/^[A-Z]/);
    for (const reason of SESSION_END_REASONS) expect(endedSessionText(reason, "RT-01"), reason).toContain("RT-01");
    expect(outOfServiceText("MOON_PHASE")).toBe("no reason was given");
    expect(unitStatusText("HAUNTED")).toBe("in a state this screen does not know");
    expect(endedSessionText("HAUNTED", "RT-01")).toContain("RT-01");
    expect(answerText("HAUNTED")).toBe("HAUNTED");
    for (const word of ["constructor", "toString", "__proto__"]) {
      expect(outOfServiceText(word)).toBe("no reason was given");
      expect(unitStatusText(word)).toBe("in a state this screen does not know");
    }
  });
});

describe("words that are built from a state, each exactly", () => {
  it("a read that failed: the producer's words for a problem, the unreachable note otherwise, naming what could not be shown", () => {
    expect(describeEquipmentReadFailure({ state: "unreachable" }, "the list of units")).toEqual({
      tone: "warning",
      what: "The server could not be reached, so the list of units cannot be shown.",
      todo: "Check the connection and try again.",
    });
    expect(describeEquipmentReadFailure({ state: "problem", problem: eq("unit-in-use") }, "the unit")).toEqual(describeEquipmentProblem(eq("unit-in-use")));
  });

  it("a command that was not sent says offline or unreachable, that nothing was saved, and what to do", () => {
    expect(describeNotSent("Your sign-on", "offline")).toEqual({
      tone: "warning",
      what: "Your sign-on could not be sent (you are offline). Nothing was saved.",
      todo: "Check the connection, then do it again.",
    });
    expect(describeNotSent("Your check", "unreachable").what).toBe("Your check could not be sent (the server could not be reached). Nothing was saved.");
    expect(describeNotSent("Your check", "unavailable").what).toBe("Your check could not be sent (the server could not be reached). Nothing was saved.");
  });

  it("the gateway's bare 404 or 405 is 'not set up here'; a 404 that carries a producer problem type is not", () => {
    const bare = (status: number): Problem => ({ type: "about:blank", title: "Not Found", status });
    expect(describeEquipmentProblem(bare(404)).what).toBe("Equipment sign-on is not set up here.");
    expect(describeEquipmentProblem(bare(405)).what).toBe("Equipment sign-on is not set up here.");
    expect(describeEquipmentProblem(bare(404)).tone).toBe("warning");
    expect(describeEquipmentProblem(eq("a-slug-this-build-does-not-know", 404)).what).not.toMatch(/not set up/);
    expect(describeEquipmentProblem({ type: "about:blank", title: "Bad Gateway", status: 502 }).what).not.toMatch(/not set up/);
  });

  it("each reason a session ended is said in its own sentence, naming the unit", () => {
    expect(endedSessionText("UNIT_OUT_OF_SERVICE", "RT-01")).toBe("RT-01 is no longer in service");
    expect(endedSessionText("SESSION_EXPIRED", "RT-01")).toBe("your sign-on to RT-01 ran out");
    expect(endedSessionText("LICENCE_REVOKED", "RT-01")).toBe("your licence for RT-01 no longer holds");
    expect(endedSessionText("LICENCE_EXPIRED", "RT-01")).toBe("your licence for RT-01 no longer holds");
    expect(endedSessionText("SUPERVISOR", "RT-01")).toBe("a supervisor signed you off RT-01");
    expect(endedSessionText("OPERATOR", "RT-01")).toBe("you were signed off RT-01");
    expect(endedSessionText(undefined, "RT-01")).toBe("your sign-on to RT-01 has ended");
  });

  it("an out-of-service reason is a phrase, and none given is said as none given", () => {
    expect(outOfServiceText("REPAIR")).toBe("it is being repaired");
    expect(outOfServiceText(undefined)).toBe("no reason was given");
  });
});
