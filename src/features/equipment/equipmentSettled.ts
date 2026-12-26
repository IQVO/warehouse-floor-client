import { describeEquipmentProblem } from "../../api/equipmentMessages";
import type { Message } from "../../api/problemMessages";
import type { Outcome } from "../../lib/commands";
import type { OutboxEntry } from "../../lib/outbox";
import { problemCode } from "../../lib/problem";

const LABELS: Record<string, string> = { "equipment-sign-off": "sign-off", "equipment-defect": "defect report" };

/** The words for a sign-off that no session answers to: nothing to end, whatever the reason. */
export const SIGN_OFF_UNKNOWN: Message = {
  tone: "info",
  what: "The system has no record of that sign-on, so there was nothing to end.",
  todo: "Nothing more to do. If a unit still shows as yours, tell your lead.",
};

/**
 * What to tell the operator about a saved equipment command that was answered on a replay (a dead network, or a
 * reload): the same words the screen uses for a direct tap, led by what the answer is about. The entry is gone from
 * the outbox, so this is the one place it is said. null: nothing the operator has to know.
 */
export function describeEquipmentSettled(entry: OutboxEntry, outcome: Outcome): Message | null {
  const label = LABELS[entry.kind] ?? "equipment action";
  const unit = entry.meta.unitCode ?? "";
  const about = unit === "" ? `Saved ${label}: ` : `Saved ${label} (${unit}): `;
  if (outcome.state === "problem") {
    if (entry.kind === "equipment-sign-off" && problemCode(outcome.problem) === "not-found") return SIGN_OFF_UNKNOWN;
    const m = describeEquipmentProblem(outcome.problem);
    return { ...m, what: `${about}${m.what}` };
  }
  if (outcome.state !== "done") return null;
  if (entry.kind === "equipment-sign-off") {
    return {
      tone: "success",
      what: unit === "" ? "Your saved sign-off was sent. You are signed off." : `Your saved sign-off from ${unit} was sent. You are signed off.`,
      todo: "Sign on to a unit when you need one.",
    };
  }
  if (entry.kind === "equipment-defect") {
    return {
      tone: "warning",
      what: `${unit === "" ? "Your saved defect report" : `Your saved defect report for ${unit}`} was sent. The unit is out of service and you are signed off it.`,
      todo: "Choose another unit if you need one.",
    };
  }
  return null;
}
