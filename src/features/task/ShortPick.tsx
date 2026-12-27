import { useState } from "react";
import { Card } from "@warehouse/ui-kit";
import { ScanInput } from "../../components/ScanInput";
import { SHORTAGE_REASONS, type ShortageReason } from "../../api/fulfillmentExecution";
import { useStation } from "../station/stationState";
import { buildShortage, isProductBarcode, SHORTAGE_LABELS } from "./shortRules";

/**
 * Report that a pick could not be done in full. The task does not publish its pick plan, so the bin and SKU are
 * optional here: the service says when it needs them.
 */
export function ShortPick({ picked, plannedSku, onBack }: { picked?: number; plannedSku?: string; onBack: () => void }) {
  const { reportShortPick, busy } = useStation();
  const [reason, setReason] = useState<ShortageReason | null>(null);
  const [quantity, setQuantity] = useState(picked === undefined ? "" : String(picked));
  const [binId, setBinId] = useState("");
  const [sku, setSku] = useState(plannedSku ?? "");
  const [refused, setRefused] = useState<string | null>(null);
  const shortage = buildShortage(reason, quantity, binId, sku);
  const sending = busy === "pick-shortage";

  function onScan(value: string) {
    setRefused(null);
    if (binId === "") setBinId(value);
    else if (isProductBarcode(value)) setRefused("That is a product barcode, not the SKU code.");
    else setSku(value);
  }

  return (
    <Card title="Report a short pick">
      <div className="floor-form">
      <fieldset className="floor-field">
        <legend>What is wrong?</legend>
        {SHORTAGE_REASONS.map((r) => (
          <label key={r} className="floor-btn">
            <input type="radio" name="floor-short-reason" checked={reason === r} onChange={() => setReason(r)} /> {SHORTAGE_LABELS[r]}
          </label>
        ))}
      </fieldset>
      <div className="floor-field">
        <label htmlFor="floor-short-qty">How many did you pick?</label>
        <input id="floor-short-qty" className="floor-input" type="number" inputMode="numeric" min={0} step={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} />
      </div>
      <dl className="floor-facts">
        <dt>Bin</dt>
        <dd className="floor-mono">{binId || "\u2014"}</dd>
        <dt>SKU</dt>
        <dd className="floor-mono">{sku || "\u2014"}</dd>
      </dl>
      {(binId === "" || sku === "") && (
        <ScanInput
          label={binId === "" ? "Scan the bin you picked from" : "Scan or type the SKU asked for"}
          hint="Needed when the task does not name the bin and item."
          onScan={onScan}
        />
      )}
      {(binId !== "" || sku !== "") && (
        <button
          type="button"
          className="floor-btn floor-btn--quiet"
          onClick={() => {
            setBinId("");
            setSku("");
          }}
        >
          Clear bin and SKU
        </button>
      )}
      {refused && (
        <p className="floor-error" role="alert">
          {refused}
        </p>
      )}
      <button
        type="button"
        className="floor-btn floor-btn--primary floor-btn--xl"
        disabled={shortage === null || sending}
        onClick={() => shortage !== null && void reportShortPick(shortage)}
      >
        {sending ? "Sending..." : "Send short pick"}
      </button>
      <button type="button" className="floor-btn" disabled={sending} onClick={onBack}>
        Back to the pick
      </button>
      </div>
    </Card>
  );
}
