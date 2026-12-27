import { own } from "../../lib/own";

const LABELS: Record<string, string> = {
  register: "station registration",
  "check-in": "check-in",
  "check-out": "check-out",
  "claim-next": "request for the next task",
  complete: "completion",
  "pick-scan": "scan",
  "break-case": "case break",
  "pick-shortage": "short pick report",
};

/** What a saved or unsent station command is called in "your ... is saved". */
export function labelFor(kind: string): string {
  return own(LABELS, kind) ?? "action";
}
