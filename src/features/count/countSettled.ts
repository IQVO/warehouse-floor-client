import { describeCounted, describeInventoryProblem } from "../../api/inventoryMessages";
import type { CycleCountResult } from "../../api/inventoryStorage";
import type { Message } from "../../api/problemMessages";
import type { Outcome } from "../../lib/commands";
import type { OutboxEntry } from "../../lib/outbox";

/** The words for a saved count answered on a replay. The count screen keeps no listener of its own for them. */
export function describeCountSettled(entry: OutboxEntry, outcome: Outcome): Message | null {
  const bin = entry.meta.binId ?? "a bin";
  if (outcome.state === "problem") {
    const m = describeInventoryProblem(outcome.problem);
    return { ...m, what: `Saved count of ${bin}: ${m.what}` };
  }
  if (outcome.state !== "done") return null;
  return describeCounted(bin, (outcome.data as CycleCountResult | undefined)?.discrepancy, true);
}
