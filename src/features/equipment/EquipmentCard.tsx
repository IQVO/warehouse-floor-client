import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Card } from "@warehouse/ui-kit";
import { usePendingCommands } from "../../app/servicesContext";
import { ScanInput } from "../../components/ScanInput";
import { useStation } from "../station/stationState";
import { useEquipment, unitLabel } from "./equipmentState";
import { UnitPicker } from "./UnitPicker";
import { readUnitCode } from "./unitScan";

/** The equipment card of an occupied station: sign on by scanning a unit's label, then sign off or report a problem. Optional: nobody has to sign on. */
export function EquipmentCard() {
  const { occupantId, held } = useStation();
  const { site, siteFromStation, setSite, session, busy, chooseUnit, signOff, reportDefect } = useEquipment();
  const pending = usePendingCommands();
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [siteDraft, setSiteDraft] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [listOpen, setListOpen] = useState(false);

  const working = busy !== null;
  const signOffPending = pending.some((e) => e.kind === "equipment-sign-off");
  const defectPending = pending.some((e) => e.kind === "equipment-defect");

  async function pick(raw: string, fromList = false) {
    const read = fromList ? { ok: true as const, code: raw } : readUnitCode(raw);
    if (!read.ok) return setError(read.message);
    setError(null);
    const next = await chooseUnit(read.code);
    if (next === "inspect") void navigate(`/equipment/inspection/${encodeURIComponent(read.code)}`);
  }

  if (occupantId === null) {
    return (
      <Card title="Equipment">
        <p className="floor-muted">Check in on this device to sign on to equipment.</p>
      </Card>
    );
  }

  if (session !== null) {
    return (
      <Card title="Equipment">
        <p>Signed on: {unitLabel(session)}</p>
        {defectPending && <p>Your defect report is saved on this device; it will be sent when the connection is back.</p>}
        {held !== null && <p className="floor-muted">Finish your task before you sign off.</p>}
        {confirming ? (
          <div className="floor-stack">
            <p>
              This takes {session.unitCode} out of service and signs you off it. Use it for a fault that makes the unit unsafe.
            </p>
            <button type="button" className="floor-btn floor-btn--primary" disabled={working || defectPending} onClick={() => void reportDefect().then(() => setConfirming(false))}>
              Report the problem
            </button>
            <button type="button" className="floor-btn floor-btn--quiet" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <div className="floor-grid">
            <button type="button" className="floor-btn" disabled={working || held !== null} onClick={() => void signOff()}>
              Sign off
            </button>
            <button type="button" className="floor-btn" disabled={working} onClick={() => setConfirming(true)}>
              Report a problem with this unit
            </button>
          </div>
        )}
      </Card>
    );
  }

  return (
    <Card title="Equipment">
      {site === null ? (
        <form
          className="floor-form"
          onSubmit={(e) => {
            e.preventDefault();
            setSite(siteDraft);
          }}
        >
          <p>To sign on to a unit this device needs the site this station is in. Enter it once; this device keeps it.</p>
          <div className="floor-field">
            <label htmlFor="floor-equipment-site">Site code</label>
            <input id="floor-equipment-site" className="floor-input" value={siteDraft} onChange={(e) => setSiteDraft(e.target.value)} autoComplete="off" />
          </div>
          <button type="submit" className="floor-btn floor-btn--primary" disabled={siteDraft.trim() === ""}>
            Save the site
          </button>
        </form>
      ) : (
        <>
          <ScanInput
            label="Scan the equipment label"
            hint="Sign on to a truck, cart or other unit before you pull work that needs it."
            disabled={working}
            onScan={(raw) => void pick(raw)}
          />
          {error !== null && (
            <p className="floor-error" role="alert">
              {error}
            </p>
          )}
          {signOffPending && <p>Your sign-off is saved on this device; it will be sent when the connection is back.</p>}
          <details className="floor-details" onToggle={(e) => setListOpen(e.currentTarget.open)}>
            <summary>Pick from the available units</summary>
            {listOpen && <UnitPicker site={site} disabled={working} onPick={(code) => void pick(code, true)} />}
          </details>
          {!siteFromStation && (
            <p className="floor-muted">
              Site {site}.{" "}
              <button type="button" className="floor-btn floor-btn--quiet" onClick={() => setSite("")}>
                Change the site
              </button>
            </p>
          )}
        </>
      )}
    </Card>
  );
}
