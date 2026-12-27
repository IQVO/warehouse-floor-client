import { own } from "../lib/own";
import { problemCode, type Problem } from "../lib/problem";
import { describeProblem, type Message } from "./problemMessages";

const CALL_LEAD = "If it keeps happening, call your lead.";

/** Plain words for inventory-storage's problem slugs on the count screen. `detail` is never shown. */
const BY_CODE: Record<string, Message> = {
  "bin-not-found": { tone: "warning", what: "The system does not know this bin.", todo: "Check the bin label, then tell your lead." },
  "concurrent-modification": { tone: "warning", what: "The bin changed while your count was being recorded.", todo: "Count it again and record the count." },
  "negative-quantity": { tone: "warning", what: "A count cannot be less than zero.", todo: "Enter the number of units in the bin." },
  "count-quantity-too-large": { tone: "warning", what: "That count is too large to record.", todo: "Check the number you entered." },
  "idempotency-key-reused": { tone: "danger", what: "That count conflicts with an earlier one.", todo: `Reload the page and count again. ${CALL_LEAD}` },
  "internal-error": { tone: "danger", what: "The server hit an unexpected error.", todo: `Try again in a moment. ${CALL_LEAD}` },
};

export const INVENTORY_PROBLEM_CODES = Object.keys(BY_CODE);

export function describeInventoryProblem(problem: Problem): Message {
  return own(BY_CODE, problemCode(problem)) ?? describeProblem(problem);
}

/** The result of a recorded count. The records' quantity is never said: a count is blind. */
export function describeCounted(binId: string, discrepancy: boolean | undefined, saved = false): Message {
  const about = `${saved ? "Saved count" : "Count"} of ${binId} recorded`;
  if (discrepancy === undefined) return { tone: "success", what: `${about}.`, todo: "Carry on with the next bin." };
  return discrepancy
    ? { tone: "warning", what: `${about}: it differs from the records.`, todo: "Leave the stock as it is and carry on. Tell your lead if something looked wrong." }
    : { tone: "success", what: `${about}: it matches.`, todo: "Carry on with the next bin." };
}
