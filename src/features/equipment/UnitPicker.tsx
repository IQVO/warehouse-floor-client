import { useEffect, useState } from "react";
import { equipmentReads, type EquipmentUnit } from "../../api/equipmentManagement";
import { describeEquipmentReadFailure } from "../../api/equipmentMessages";
import type { Message } from "../../api/problemMessages";
import { useServices } from "../../app/servicesContext";

interface Row {
  unit: EquipmentUnit;
  typeName: string;
}

/**
 * The units of the site that can be signed on to (or that await their pre-use check), in the producer's own words
 * for the type. Read only when the operator opens the list: a station that never opens it makes no request.
 */
export function UnitPicker({ site, disabled, onPick }: { site: string; disabled: boolean; onPick: (unitCode: string) => void }) {
  const { fetchFn } = useServices();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failure, setFailure] = useState<Message | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const [ready, waiting, types] = await Promise.all([
        equipmentReads.listUnits(site, { status: "AVAILABLE" }, fetchFn()),
        equipmentReads.listUnits(site, { status: "AWAITING_INSPECTION" }, fetchFn()),
        equipmentReads.listTypes(fetchFn()),
      ]);
      if (!live) return;
      for (const r of [ready, waiting]) {
        if (r.state !== "done") return setFailure(describeEquipmentReadFailure(r, "the list of units"));
      }
      const names = new Map(types.state === "done" ? types.data.map((t) => [t.code, t.name]) : []);
      const all = [...(ready.state === "done" ? ready.data : []), ...(waiting.state === "done" ? waiting.data : [])];
      setRows(all.map((unit) => ({ unit, typeName: names.get(unit.type_code) ?? unit.type_code })));
    })();
    return () => {
      live = false;
    };
  }, [site, fetchFn]);

  if (failure !== null) {
    return (
      <p className="floor-error" role="alert">
        {failure.what} {failure.todo}
      </p>
    );
  }
  if (rows === null) return <p className="floor-muted">Loading the units...</p>;
  if (rows.length === 0) return <p className="floor-muted">No unit is free at {site} right now.</p>;
  return (
    <ul className="floor-stack" aria-label="Units you can sign on to">
      {rows.map(({ unit, typeName }) => (
        <li key={unit.unit_id}>
          <button type="button" className="floor-btn" disabled={disabled} onClick={() => onPick(unit.unit_code)}>
            {unit.unit_code} ({typeName}){unit.status === "AWAITING_INSPECTION" ? ", needs its pre-use check" : ""}
          </button>
        </li>
      ))}
    </ul>
  );
}
