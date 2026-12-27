import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Card } from "@warehouse/ui-kit";
import { equipmentReads, type Answer, type Checklist, type EquipmentType, type EquipmentUnit } from "../../api/equipmentManagement";
import { answerText, describeEquipmentReadFailure, outOfServiceText, unitStatusText } from "../../api/equipmentMessages";
import type { Message } from "../../api/problemMessages";
import { useServices } from "../../app/servicesContext";
import { useEquipment } from "./equipmentState";

type Loaded =
  | { state: "loading" }
  | { state: "failed"; message: Message }
  | { state: "blocked"; message: string }
  | { state: "ready"; unit: EquipmentUnit; type: EquipmentType; checklist: Checklist };

/** /equipment/inspection/:code: the pre-use checklist of a unit, one tap per item, codes only (no note, no photo). */
export function InspectionScreen() {
  const { code = "" } = useParams();
  const { fetchFn } = useServices();
  const { site, busy, submitInspection } = useEquipment();
  const navigate = useNavigate();
  const [loaded, setLoaded] = useState<Loaded>({ state: "loading" });
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [failedItems, setFailedItems] = useState<string[] | null>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (site === null) return;
    let live = true;
    void (async () => {
      const unit = await equipmentReads.getUnit(site, code, fetchFn());
      if (!live) return;
      if (unit.state !== "done") return setLoaded({ state: "failed", message: describeEquipmentReadFailure(unit, "this unit") });
      const status = unit.data.status;
      if (status !== "AWAITING_INSPECTION" && status !== "AVAILABLE") {
        const why = status === "OUT_OF_SERVICE" ? `: ${outOfServiceText(unit.data.out_of_service?.reason)}` : "";
        return setLoaded({ state: "blocked", message: `${code} is ${unitStatusText(status)}${why}. Choose another unit.` });
      }
      const type = await equipmentReads.getType(unit.data.type_code, fetchFn());
      if (!live) return;
      if (type.state !== "done") return setLoaded({ state: "failed", message: describeEquipmentReadFailure(type, "this unit's checklist") });
      const { checklist_template_id: id, checklist_template_version: version } = type.data;
      if (type.data.requires_pre_use_check !== true || id === undefined || version === undefined) {
        return setLoaded({ state: "blocked", message: `${type.data.name} needs no pre-use check. Sign on to ${code} from the station screen.` });
      }
      const list = await equipmentReads.getChecklist(id, version, fetchFn());
      if (!live) return;
      if (list.state !== "done") return setLoaded({ state: "failed", message: describeEquipmentReadFailure(list, "the checklist") });
      setAnswers({});
      setLoaded({ state: "ready", unit: unit.data, type: type.data, checklist: list.data });
    })();
    return () => {
      live = false;
    };
  }, [site, code, fetchFn, round]);

  const send = useCallback(
    async (checklist: Checklist) => {
      const r = await submitInspection(code, checklist, answers);
      if (r.result === "PASS") void navigate("/");
      else if (r.result === "FAIL") setFailedItems(r.failedItemCodes);
      else if (r.result === "reload") setRound((n) => n + 1);
    },
    [submitInspection, code, answers, navigate],
  );

  const back = (
    <Link className="floor-btn floor-btn--xl" to="/">
      Back to the station
    </Link>
  );

  if (site === null) {
    return (
      <Card title="Pre-use check">
        <p>This device does not know the site yet. Enter it on the station screen first.</p>
        {back}
      </Card>
    );
  }
  if (loaded.state === "loading") return <p className="floor-muted">Loading the checklist...</p>;
  if (loaded.state === "blocked") {
    return (
      <Card title="Pre-use check">
        <p>{loaded.message}</p>
        {back}
      </Card>
    );
  }
  if (loaded.state === "failed") {
    return (
      <Card title="Pre-use check">
        <p className="floor-error" role="alert">
          {loaded.message.what} {loaded.message.todo}
        </p>
        {back}
      </Card>
    );
  }

  const { unit, type, checklist } = loaded;
  if (failedItems !== null) {
    const names = failedItems.map((c) => checklist.items.find((i) => i.item_code === c)?.text ?? c);
    return (
      <Card title="Pre-use check failed">
        <p className="floor-error" role="alert">
          {unit.unit_code} has been taken out of service. Choose another unit.
        </p>
        {names.length > 0 && (
          <>
            <p>What failed:</p>
            <ul>
              {names.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          </>
        )}
        {back}
      </Card>
    );
  }

  const ready = checklist.items.every((i) => answers[i.item_code] !== undefined);
  return (
    <div className="floor-stack">
      <Card title={`${checklist.title}: ${unit.unit_code} (${type.name})`}>
        <p className="floor-muted">Answer every item, then send the checklist. Nothing is typed.</p>
        {checklist.items.map((item) => {
          const options: Answer[] = item.allow_not_applicable ? ["OK", "DEFECT", "NOT_APPLICABLE"] : ["OK", "DEFECT"];
          return (
            <fieldset key={item.item_code} className="floor-checklist">
              <legend>
                {item.text}
                {item.required ? "" : " (optional)"}
              </legend>
              <div className="floor-grid">
                {options.map((option) => (
                  <button
                    key={option}
                    type="button"
                    className={`floor-btn${answers[item.item_code] === option ? " floor-btn--primary" : ""}`}
                    aria-pressed={answers[item.item_code] === option}
                    onClick={() => setAnswers((a) => ({ ...a, [item.item_code]: option }))}
                  >
                    {answerText(option)}
                  </button>
                ))}
              </div>
            </fieldset>
          );
        })}
        <button type="button" className="floor-btn floor-btn--primary floor-btn--xl" disabled={!ready || busy !== null} onClick={() => void send(checklist)}>
          Send the checklist
        </button>
      </Card>
      {back}
    </div>
  );
}
