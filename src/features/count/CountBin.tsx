import { useState } from "react";
import { Card } from "@warehouse/ui-kit";
import { describeCounted, describeInventoryProblem } from "../../api/inventoryMessages";
import { inventoryStorageApi, type CountTask } from "../../api/inventoryStorage";
import type { Message } from "../../api/problemMessages";
import { useServices } from "../../app/servicesContext";
import { countOf } from "../task/shortRules";

const OFFLINE: Message = { tone: "warning", what: "You are offline. The count was not sent.", todo: "Record it when the connection is back; count again if stock may have moved." };

/** One bin, already scanned: enter what is in it. 0 is a valid count. */
export function CountBin({
  task,
  sending,
  onSending,
  onRecorded,
  onSay,
  onBack,
}: {
  task: CountTask;
  sending: boolean;
  onSending: (sending: boolean) => void;
  onRecorded: () => void;
  onSay: (m: Message | null) => void;
  onBack: () => void;
}) {
  const { runner, connectivity } = useServices();
  const [text, setText] = useState("");
  const quantity = countOf(text);

  async function record() {
    if (quantity === undefined) return;
    // A count queued for hours would be booked against stock that has moved since: only a lost answer is replayed.
    if (!connectivity.isBrowserOnline()) return onSay(OFFLINE);
    onSay(null);
    onSending(true);
    const outcome = await inventoryStorageApi(runner).recordCycleCount(task, quantity);
    onSending(false);
    if (outcome.state === "problem") onSay(describeInventoryProblem(outcome.problem));
    if (outcome.state === "done") {
      onSay(describeCounted(task.binId, outcome.data?.discrepancy));
      onRecorded();
    }
  }

  return (
    <Card title="Count the bin">
      <div className="floor-form">
      <p>
        Count every unit in <span className="floor-mono">{task.binId}</span>, of all items.
      </p>
      <div className="floor-field">
        <label htmlFor="floor-count-qty">Units in the bin</label>
        <input id="floor-count-qty" className="floor-input" type="number" inputMode="numeric" min={0} step={1} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      <button type="button" className="floor-btn floor-btn--primary floor-btn--xl" disabled={quantity === undefined || sending} onClick={() => void record()}>
        {sending ? "Recording..." : "Record count"}
      </button>
      <button type="button" className="floor-btn" disabled={sending} onClick={onBack}>
        Back to the list
      </button>
      </div>
    </Card>
  );
}
