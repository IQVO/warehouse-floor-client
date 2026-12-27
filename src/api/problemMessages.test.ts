import { describe, expect, it } from "vitest";
import { PROBLEM_CODES, describeProblem, describeQueued } from "./problemMessages";
import { describeFinding, describeReceivingProblem } from "./receivingMessages";
import { describeYardProblem } from "./yardMessages";
import { purposeText, reasonText } from "../features/yard/yardFormat";
import type { Problem } from "../lib/problem";

const T = "https://errors.fulfillment-execution.warehouse-systems.dev";
const p = (slug: string, status: number, title = "T", detail = "usecases: x"): Problem => ({ type: `${T}/${slug}`, title, status, detail });

describe("describeProblem", () => {
  it.each([
    "station-not-found",
    "no-claimable-task",
    "station-occupied",
    "station-not-occupied",
    "task-not-found",
    "task-not-claimed",
    "task-not-owner",
    "task-already-completed",
    "invalid-request",
    "idempotency-key-required",
    "idempotency-key-invalid",
    "idempotency-key-reused",
    "station-location-not-workcenter",
    "relocation-confirmation-required",
    "invalid-relocation-confirmation",
    "not-relocation-task",
    "replenishment-confirmation-required",
    "invalid-replenishment-confirmation",
    "unknown-gtin",
    "invalid-scanned-gtin",
    "scan-sku-mismatch",
    "scan-level-mismatch",
    "pick-over-quantity",
    "no-pick-plan",
    "case-break-rejected",
    "not-case-break-task",
    "case-break-completion-required",
    "case-break-unavailable",
    "equipment-required",
    "internal-error",
  ])("%s has a what and a to-do and never echoes the engineer-facing detail", (slug) => {
    const m = describeProblem(p(slug, 409, "Title", "usecases: engineer wording"));
    expect(m.what.length).toBeGreaterThan(10);
    expect(m.todo.length).toBeGreaterThan(5);
    expect(`${m.what} ${m.todo}`).not.toContain("usecases");
  });

  it("explains a gateway HTML 404 as a setup problem, and a 5xx as the service not answering", () => {
    expect(describeProblem({ type: "about:blank", title: "Not Found", status: 404 }).what).toMatch(/cannot be reached/);
    expect(describeProblem({ type: "about:blank", title: "Bad Gateway", status: 502 }).what).toMatch(/not answering/);
  });

  it("falls back to the service's own category title for a code this build does not know", () => {
    const m = describeProblem(p("brand-new-code", 422, "Something new happened"));
    expect(m.what).toBe("Something new happened.");
    expect(m.todo).toMatch(/call your lead/);
  });
});

describe("fulfillment-execution problem copy", () => {
  /**
   * The slugs the station and task screens meet that this build has words for. A slug the service adds to one of
   * those calls goes here first: this list failing is how a missing copy is caught (the contract test checks each
   * name against the producer's OpenAPI).
   */
  const SLUGS = [
    "station-not-found", "no-claimable-task", "station-occupied", "station-not-occupied", "task-not-found", "task-not-claimed", "task-not-owner",
    "task-already-completed", "invalid-request", "idempotency-key-required", "idempotency-key-invalid", "idempotency-key-reused",
    "station-location-not-workcenter", "relocation-confirmation-required", "invalid-relocation-confirmation", "not-relocation-task",
    "replenishment-confirmation-required", "invalid-replenishment-confirmation", "unknown-gtin", "invalid-scanned-gtin", "scan-sku-mismatch",
    "scan-level-mismatch", "pick-over-quantity", "no-pick-plan", "case-break-rejected", "not-case-break-task", "case-break-completion-required",
    "case-break-unavailable", "equipment-required", "internal-error",
  ];

  it("has copy for each slug", () => {
    for (const slug of SLUGS) expect(PROBLEM_CODES, slug).toContain(slug);
  });

  it("equipment-required says what the station lacks and what to do, without a code or a status", () => {
    const m = describeProblem(p("equipment-required", 409, "The next task needs equipment this station does not hold", "usecases: access:LIFT_HIGH, hu:pallet"));
    expect(m.what).toBe("The next task needs equipment this station does not hold.");
    expect(m.todo).toMatch(/sign on to a suitable unit/i);
    expect(m.todo).toMatch(/scan its label/i);
    expect(m.todo).toMatch(/ask your lead/i);
    expect(`${m.what} ${m.todo}`).not.toMatch(/usecases|access:|hu:|409/);
  });
});

describe("describeProblem with a title that is only punctuation (shrunk by fast-check)", () => {
  it.each([" . ", ".", "...", " "])("%j does not become a lone dot", (title) => {
    expect(describeProblem(p("brand-new-code", 422, title)).what).toBe("The system refused that request.");
  });
});

describe("lookups by a code the server sent never read Object.prototype (shrunk by fast-check)", () => {
  it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])("%s is an unknown code, not a table hit", (word) => {
    const generic = describeProblem(p("brand-new-code", 422, "T"));
    for (const describe of [describeProblem, describeReceivingProblem, describeYardProblem]) {
      expect(describe(p(word, 422, "T"))).toEqual(generic);
    }
    expect(describeFinding({ kind: word }).title).toBe("The system flagged this scan");
    expect(reasonText(word as never)).toBe(word);
    expect(purposeText(word as never)).toBe(word);
  });
});

describe("describeQueued", () => {
  it("tells the operator the action is saved and that they need not repeat it", () => {
    const m = describeQueued("completion", "offline");
    expect(m.what).toMatch(/offline.*completion is saved/);
    expect(m.todo).toMatch(/do not need to repeat/);
  });
});
