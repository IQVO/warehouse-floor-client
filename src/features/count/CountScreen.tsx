import { useState } from "react";
import { Card } from "@warehouse/ui-kit";
import { ScanInput } from "../../components/ScanInput";
import type { CountTask } from "../../api/inventoryStorage";
import type { Message } from "../../api/problemMessages";
import { usePendingCommands, useServices } from "../../app/servicesContext";
import { siteFromLocation } from "../equipment/unitScan";
import { useStation } from "../station/stationState";
import { CountBin } from "./CountBin";
import { SitePrompt } from "./SitePrompt";
import { useCountTasks } from "./useCountTasks";

export const COUNT_SITE_KEY = "wfc.count.v1";

const REASONS: Record<string, string> = {
  MANUAL: "asked for",
  LOW_AFTER_PICK: "low after a pick",
  OVERAGE: "recount of a surplus",
  CADENCE: "routine count",
  OBSERVATION: "a difference was seen",
};

/** Count the bins the count programme asks for (inventory-storage). Scan the bin, enter what is there. */
export function CountScreen() {
  const { store, runner } = useServices();
  const { station } = useStation();
  const stationSite = siteFromLocation(station?.locationCode);
  const [typedSite, setTypedSite] = useState<string | null>(() => store.getItem(COUNT_SITE_KEY));
  const site = stationSite ?? typedSite;
  const { list, reload } = useCountTasks(site);
  const pending = usePendingCommands();
  const [open, setOpen] = useState<CountTask | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [sending, setSending] = useState(false);

  if (site === null) {
    return (
      <SitePrompt
        onSite={(next) => {
          store.setItem(COUNT_SITE_KEY, next);
          setTypedSite(next);
        }}
      />
    );
  }

  const tasks = list.state === "done" ? list.tasks : [];
  // The entry is in the outbox while the request is in flight too: it is "saved" only once there is no answer.
  const saved = !sending && open !== null && pending.some((e) => e.kind === "cycle-count" && e.meta.countTaskId === open.id);

  function onScan(value: string) {
    const found = tasks.find((t) => t.binId.toLowerCase() === value.toLowerCase());
    setMessage(found ? null : { tone: "warning", what: "No open count for that bin.", todo: "Scan a bin from the list, or refresh it." });
    if (found) setOpen(found);
  }

  return (
    <div className="floor-stack">
      {message && (
        <div className={`floor-notice floor-notice--${message.tone}`} role={message.tone === "success" ? "status" : "alert"}>
          <p className="floor-notice__what">{message.what}</p>
          <p className="floor-notice__todo">{message.todo}</p>
        </div>
      )}
      {open === null && (
        <Card title="Bins to count">
          {list.state === "done" && tasks.length > 0 && <ScanInput label="Scan the bin you are counting" onScan={onScan} />}
          {list.state === "loading" && <p>Reading the list...</p>}
          {list.state === "failed" && <p role="alert">The list of counts could not be read.</p>}
          {list.state === "done" && tasks.length === 0 && <p>No bin is waiting to be counted.</p>}
          {tasks.length > 0 && (
            <ul aria-label="Bins to count" className="floor-steps">
              {tasks.map((t) => (
                <li key={t.id}>
                  <span className="floor-mono">{t.binId}</span> ({REASONS[t.reason] ?? "count"}, due {new Date(t.dueAt).toLocaleString()})
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="floor-btn" onClick={reload}>
            Refresh
          </button>
        </Card>
      )}
      {open !== null && saved && (
        <output className="floor-notice floor-notice--warning">
          <p className="floor-notice__what">Count saved on this device.</p>
          <p className="floor-notice__todo">It will be sent when the server answers. You do not need to repeat it.</p>
          <button type="button" className="floor-btn" onClick={() => void runner.flush()}>
            Retry now
          </button>
          <button type="button" className="floor-btn" onClick={() => setOpen(null)}>
            Back to the list
          </button>
        </output>
      )}
      {open !== null && !saved && tasks.some((t) => t.id === open.id) && (
        <CountBin
          key={open.id}
          task={open}
          sending={sending}
          onSending={setSending}
          onSay={setMessage}
          onBack={() => setOpen(null)}
          onRecorded={() => {
            setOpen(null);
            reload();
          }}
        />
      )}
      {open !== null && !saved && !tasks.some((t) => t.id === open.id) && (
        <button type="button" className="floor-btn" onClick={() => setOpen(null)}>
          Back to the list
        </button>
      )}
    </div>
  );
}
