import { describe, expect, it } from "vitest";
import { describeInventoryProblem } from "../../api/inventoryMessages";
import type { Outcome } from "../../lib/commands";
import type { OutboxEntry } from "../../lib/outbox";
import { describeCountSettled } from "./countSettled";

const entry = { meta: { binId: "A-1" } } as unknown as OutboxEntry;
const done = (data: unknown): Outcome => ({ state: "done", status: 200, data, serverTime: undefined });
const problem = (slug: string): Outcome => ({ state: "problem", status: 409, problem: { type: `x/${slug}`, title: "Title", status: 409 } });

describe("replayed counts", () => {
  it("says the result, whether it matched or not, or neither when the answer cannot be read", () => {
    expect(describeCountSettled(entry, done({ discrepancy: false }))).toMatchObject({ tone: "success", what: "Saved count of A-1 recorded: it matches." });
    expect(describeCountSettled(entry, done({ discrepancy: true }))).toMatchObject({ tone: "warning", what: "Saved count of A-1 recorded: it differs from the records." });
    expect(describeCountSettled(entry, done(undefined))).toMatchObject({ what: "Saved count of A-1 recorded." });
    expect(describeCountSettled({ meta: {} } as unknown as OutboxEntry, done(undefined))?.what).toBe("Saved count of a bin recorded.");
  });

  it("says a refusal in inventory words, naming the bin", () => {
    expect(describeCountSettled(entry, problem("concurrent-modification"))?.what).toBe("Saved count of A-1: The bin changed while your count was being recorded.");
    expect(describeCountSettled(entry, { state: "queued", key: "k", reason: "offline" })).toBeNull();
  });

  it("falls back to the shared words for a slug it does not know", () => {
    expect(describeInventoryProblem({ type: "x/new-thing", title: "Something new", status: 409 }).what).toBe("Something new.");
  });
});
