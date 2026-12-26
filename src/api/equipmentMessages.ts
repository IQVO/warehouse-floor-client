import { describeProblem, type Message } from "./problemMessages";
import { problemCode, type Problem } from "../lib/problem";
import { own } from "../lib/own";

const CALL_LEAD = "If it keeps happening, call your lead.";
const OTHER_UNIT = "Choose another unit.";

/**
 * Problem slugs of equipment-management that the sign-on, pre-use check, defect and sign-off screens can meet (slug =
 * last path segment of the problem `type`). The service's `detail` is engineer wording and is never shown. Copy is
 * written only for a fix the operator can make; the rest says "tell your lead".
 */
const BY_CODE: Record<string, Message> = {
  "not-found": {
    tone: "warning",
    what: "The system does not know that unit.",
    todo: "Scan the label again, or choose a unit from the list.",
  },
  "type-not-found": {
    tone: "warning",
    what: "The system does not know what kind of equipment this unit is.",
    todo: `Tell your lead and choose another unit.`,
  },
  "unit-out-of-service": { tone: "warning", what: "This unit is out of service.", todo: OTHER_UNIT },
  "unit-in-use": { tone: "warning", what: "Another operator has this unit.", todo: OTHER_UNIT },
  "unit-not-available": { tone: "warning", what: "This unit is not available right now (it may be charging).", todo: OTHER_UNIT },
  "inspection-required": {
    tone: "warning",
    what: "This unit needs a fresh pre-use check before you can sign on.",
    todo: "Answer the checklist, then sign on again.",
  },
  "inspection-not-required": {
    tone: "info",
    what: "This kind of unit needs no pre-use check.",
    todo: "Sign on to it directly.",
  },
  "template-version-stale": {
    tone: "warning",
    what: "The checklist changed while you were answering it. Nothing was recorded.",
    todo: "Open the checklist again and answer it again.",
  },
  "associate-already-signed-on": {
    tone: "warning",
    what: "You are already signed on to another unit.",
    todo: "Sign off from that unit first, or carry on with it.",
  },
  "licence-missing": {
    tone: "warning",
    what: "The system has no licence on record for you for this kind of unit.",
    todo: `${OTHER_UNIT} Tell your lead if you should hold one.`,
  },
  "licence-expired": {
    tone: "warning",
    what: "Your licence for this kind of unit has expired.",
    todo: `${OTHER_UNIT} Tell your lead.`,
  },
  "licence-not-yet-valid": {
    tone: "warning",
    what: "Your licence for this kind of unit is not valid yet.",
    todo: `${OTHER_UNIT} Tell your lead.`,
  },
  "illegal-transition": {
    tone: "warning",
    what: "That cannot be done in the state the unit is in now. Someone may have just changed it.",
    todo: "Look at the unit again before you retry.",
  },
  "required-item-unanswered": {
    tone: "warning",
    what: "Not every item of the checklist was answered.",
    todo: "Answer every item, then send it again.",
  },
  "unknown-item": {
    tone: "warning",
    what: "The checklist you answered is not the one the system has now.",
    todo: "Open the checklist again and answer it again.",
  },
  "not-applicable-not-allowed": {
    tone: "warning",
    what: "One item cannot be answered as not applicable.",
    todo: "Answer it OK or Defect, then send the checklist again.",
  },
  "invalid-answer": {
    tone: "danger",
    what: "An answer on the checklist was not one the system accepts.",
    todo: `Open the checklist again and answer it again. ${CALL_LEAD}`,
  },
  "invalid-inspection": {
    tone: "danger",
    what: "The system could not accept that checklist.",
    todo: `Open the checklist again and answer it again. ${CALL_LEAD}`,
  },
  "invalid-associate-id": {
    tone: "warning",
    what: "The system did not accept the badge ID you checked in with.",
    todo: "Check out, then check in again with your badge.",
  },
  "invalid-station-id": {
    tone: "warning",
    what: "The system did not accept this station's ID.",
    todo: `Tell your lead. ${CALL_LEAD}`,
  },
  "invalid-reason-code": {
    tone: "danger",
    what: "The system did not accept that sign-off.",
    todo: `Try again. ${CALL_LEAD}`,
  },
  "malformed-request-body": { tone: "danger", what: "The system could not read that request.", todo: `Try again. ${CALL_LEAD}` },
  "unknown-query-parameter": { tone: "danger", what: "The system could not read that request.", todo: `Reload the page and try again. ${CALL_LEAD}` },
  "invalid-query-parameter": { tone: "danger", what: "The system could not read that request.", todo: `Reload the page and try again. ${CALL_LEAD}` },
  "invalid-path-parameter": {
    tone: "warning",
    what: "That unit code is not one the system can look up.",
    todo: "Scan the label again, or choose a unit from the list.",
  },
  "invalid-query": { tone: "danger", what: "The system could not read that request.", todo: `Reload the page and try again. ${CALL_LEAD}` },
  "payload-too-large": { tone: "danger", what: "The system could not accept that request: it was too large.", todo: `Try again. ${CALL_LEAD}` },
  "unsupported-media-type": { tone: "danger", what: "The system could not read that request.", todo: `Reload the page and try again. ${CALL_LEAD}` },
  "temporarily-unavailable": {
    tone: "warning",
    what: "The equipment service is busy right now. Nothing was changed.",
    todo: "Try again in a moment.",
  },
};

/** Equipment copy first; anything else falls back to the shared table (idempotency, 5xx, gateway). */
export function describeEquipmentProblem(problem: Problem): Message {
  const known = own(BY_CODE, problemCode(problem));
  if (known !== undefined) return known;
  // Kong has no route for the service yet (a gateway 404/405 with no problem document): equipment is not set up here.
  if (problem.type === "about:blank" && (problem.status === 404 || problem.status === 405)) {
    return {
      tone: "warning",
      what: "Equipment sign-on is not set up here.",
      todo: "You can work without it, unless your next task needs equipment. Tell your lead.",
    };
  }
  return describeProblem(problem);
}

/** A read that failed: the producer's problem in words, or the unreachable note. */
export function describeEquipmentReadFailure(result: { state: "problem"; problem: Problem } | { state: "unreachable" }, what: string): Message {
  return result.state === "problem"
    ? describeEquipmentProblem(result.problem)
    : { tone: "warning", what: `The server could not be reached, so ${what} cannot be shown.`, todo: "Check the connection and try again." };
}

/** What to say when an online-only command (sign-on, the pre-use check) was not sent: it is not saved, the operator repeats it. */
export function describeNotSent(what: string, reason: "offline" | "unreachable" | "unavailable"): Message {
  return {
    tone: "warning",
    what: `${what} could not be sent (${reason === "offline" ? "you are offline" : "the server could not be reached"}). Nothing was saved.`,
    todo: "Check the connection, then do it again.",
  };
}

/** Problem slugs this build has copy for (the test asserts the OpenAPI ones are all here). */
export const EQUIPMENT_PROBLEM_CODES = Object.keys(BY_CODE);

const STATUS_WORDS: Record<string, string> = {
  AVAILABLE: "available",
  AWAITING_INSPECTION: "waiting for its pre-use check",
  IN_USE: "in use by another operator",
  CHARGING: "charging",
  OUT_OF_SERVICE: "out of service",
};
export function unitStatusText(status: string): string {
  return own(STATUS_WORDS, status) ?? "in a state this screen does not know";
}

const OUT_OF_SERVICE_WORDS: Record<string, string> = {
  FAILED_INSPECTION: "it failed its pre-use check",
  DEFECT_REPORTED: "a defect was reported on it",
  REPAIR: "it is being repaired",
  DAMAGE: "it is damaged",
  MAINTENANCE: "it is in maintenance",
  OTHER: "a lead took it out of service",
};
export function outOfServiceText(reason: string | undefined): string {
  return (reason === undefined ? undefined : own(OUT_OF_SERVICE_WORDS, reason)) ?? "no reason was given";
}

const ANSWER_WORDS: Record<string, string> = { OK: "OK", DEFECT: "Defect", NOT_APPLICABLE: "Not applicable" };
export function answerText(answer: string): string {
  return own(ANSWER_WORDS, answer) ?? answer;
}

/** Why a session ended, in the sentence that explains a task that went back to the pool. */
export function endedSessionText(reason: string | undefined, unit: string): string {
  switch (reason) {
    case "UNIT_OUT_OF_SERVICE":
      return `${unit} is no longer in service`;
    case "SESSION_EXPIRED":
      return `your sign-on to ${unit} ran out`;
    case "LICENCE_REVOKED":
    case "LICENCE_EXPIRED":
      return `your licence for ${unit} no longer holds`;
    case "SUPERVISOR":
      return `a supervisor signed you off ${unit}`;
    case "OPERATOR":
      return `you were signed off ${unit}`;
    default:
      return `your sign-on to ${unit} has ended`;
  }
}
