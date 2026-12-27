import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EQUIPMENT_BASE, equipmentManagementApi, equipmentReads, type Session } from "../../api/equipmentManagement";
import { describeEquipmentProblem, describeEquipmentReadFailure, describeNotSent, endedSessionText, outOfServiceText, unitStatusText } from "../../api/equipmentMessages";
import type { TaskType } from "../../api/fulfillmentExecution";
import { describeProblem, describeQueued, type Message } from "../../api/problemMessages";
import { useServices } from "../../app/servicesContext";
import { problemCode } from "../../lib/problem";
import { useStation } from "../station/stationState";
import { describeEquipmentSettled, SIGN_OFF_UNKNOWN } from "./equipmentSettled";
import {
  EQUIPMENT_KEY, EquipmentContext, RE_ASK_AFTER_MS, RE_ASK_WINDOW_MS, loadEquipment, unitLabel,
  type ActiveSession, type ChooseResult, type EquipmentApi, type EquipmentNoticeState, type EquipmentResult, type InspectionResult,
} from "./equipmentState";
import { siteFromLocation } from "./unitScan";

const problemNamed = (slug: string) => ({ type: `x/${slug}`, title: "", status: 409 });
/** The two station notices this provider listens for: it never edits the station provider, it reads what it says. */
const TASK_GONE = describeProblem(problemNamed("task-not-claimed")).what;
const EQUIPMENT_REQUIRED = describeProblem(problemNamed("equipment-required")).what;
const NO = { ok: false, queued: false } as const;

/**
 * Equipment sign-on state, mounted inside the station provider (it reads the station and the occupant). Sign-on and
 * the pre-use inspection are online-only; sign-off and the defect report are persisted commands, answered here even
 * when the answer arrives on a replay. With nobody signed on it makes no request at all.
 */
export function EquipmentProvider({ children }: { children: ReactNode }) {
  const { store, runner, fetchFn, now: clock } = useServices();
  const { station, occupantId, held, notice: stationNotice, claimNext } = useStation();
  const api = useMemo(() => equipmentManagementApi(runner), [runner]);

  const [state, setState] = useState(() => loadEquipment(store.getItem(EQUIPMENT_KEY)));
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<EquipmentNoticeState | null>(null);
  const seq = useRef(0);
  const lostAnswer = useRef(false);
  const lastPull = useRef<TaskType | null>(null);
  const reAsked = useRef<string | null>(null);
  const stationSite = siteFromLocation(station?.locationCode);
  const site = stationSite ?? state.site;
  const latest = useRef({ station, occupantId, held, claimNext, session: state.session, site });
  useEffect(() => {
    latest.current = { station, occupantId, held, claimNext, session: state.session, site };
  });

  useEffect(() => {
    store.setItem(EQUIPMENT_KEY, JSON.stringify(state));
  }, [store, state]);

  const say = useCallback((m: Message) => {
    seq.current += 1;
    setNotice({ ...m, id: seq.current });
  }, []);
  const clearSession = useCallback((sessionId?: string) => {
    setState((s) => (s.session !== null && (sessionId === undefined || s.session.sessionId === sessionId) ? { ...s, session: null } : s));
  }, []);

  const adopt = useCallback(
    (s: Session): ActiveSession => {
      const session: ActiveSession = {
        sessionId: s.session_id, site: s.site, unitCode: s.unit_code, typeCode: s.type_code, stationId: s.station_id ?? latest.current.station?.id ?? "",
        associateId: s.associate_id, signedOnAt: clock(),
      };
      setState((st) => ({ ...st, session }));
      // The type's own name, for "RT-01 (Reach truck)": best effort, the sign-on does not wait for it.
      void equipmentReads.getType(s.type_code, fetchFn()).then((r) => {
        if (r.state === "done") setState((st) => (st.session?.sessionId === session.sessionId ? { ...st, session: { ...st.session, typeName: r.data.name } } : st));
      });
      return session;
    },
    [clock, fetchFn],
  );

  const run = useCallback(async <T,>(kind: string, fn: () => Promise<T>): Promise<T> => {
    setBusy(kind);
    try {
      return await fn();
    } finally {
      setBusy(null);
    }
  }, []);

  const signOnTo = useCallback(
    async (code: string): Promise<ChooseResult> => {
      const { station: st, occupantId: who, site: where } = latest.current;
      if (st === null || who === null || where === null) return "stay";
      if (lostAnswer.current) {
        // The last sign-on may have been applied with its answer lost: ask what this person is signed on to before sending another.
        lostAnswer.current = false;
        const mine = await equipmentReads.activeSessions(where, who, fetchFn());
        const first = mine.state === "done" ? mine.data[0] : undefined;
        if (first !== undefined) {
          const session = adopt(first);
          say({ tone: "success", what: `You are signed on to ${session.unitCode}.`, todo: "Pull work when you are ready." });
          return "signed-on";
        }
      }
      const outcome = await api.signOn(where, code, who, st.id);
      if (outcome.state === "unsent") {
        lostAnswer.current = outcome.reason === "unreachable";
        say(describeNotSent("Your sign-on", outcome.reason));
        return "stay";
      }
      if (outcome.state === "problem") {
        say(describeEquipmentProblem(outcome.problem));
        return problemCode(outcome.problem) === "inspection-required" ? "inspect" : "stay";
      }
      if (outcome.state === "queued" || outcome.data === undefined) return "stay";
      const session = adopt(outcome.data);
      say({ tone: "success", what: `You are signed on to ${session.unitCode}.`, todo: "Pull work when you are ready." });
      return "signed-on";
    },
    [api, adopt, say, fetchFn],
  );

  const chooseUnit = useCallback(
    (code: string): Promise<ChooseResult> =>
      run("choose-unit", async () => {
        const where = latest.current.site;
        if (where === null) return "stay";
        const read = await equipmentReads.getUnit(where, code, fetchFn());
        if (read.state !== "done") {
          say(describeEquipmentReadFailure(read, "that unit"));
          return "stay";
        }
        const { unit_code: name, status } = read.data;
        switch (status) {
          case "AVAILABLE":
            return signOnTo(code);
          case "AWAITING_INSPECTION":
            return "inspect";
          case "OUT_OF_SERVICE":
            say({ tone: "warning", what: `${name} is out of service: ${outOfServiceText(read.data.out_of_service?.reason)}.`, todo: "Choose another unit." });
            return "stay";
          case "IN_USE":
            say({ tone: "warning", what: "Another operator has this unit.", todo: "Choose another unit." });
            return "stay";
          default:
            say({ tone: "warning", what: `${name} is ${unitStatusText(status)}.`, todo: "Choose another unit." });
            return "stay";
        }
      }),
    [run, say, fetchFn, signOnTo],
  );

  const submitInspection = useCallback<EquipmentApi["submitInspection"]>(
    (code, checklist, answers) =>
      run("inspection", async (): Promise<InspectionResult> => {
        const { occupantId: who, site: where } = latest.current;
        if (who === null || where === null) return { result: "problem" };
        const outcome = await api.submitInspection(where, code, { associate_id: who, template_version: checklist.version, answers });
        if (outcome.state === "unsent") {
          say(describeNotSent("Your answers", outcome.reason));
          return { result: "unsent" };
        }
        if (outcome.state === "problem") {
          say(describeEquipmentProblem(outcome.problem));
          return ["template-version-stale", "unknown-item"].includes(problemCode(outcome.problem)) ? { result: "reload" } : { result: "problem" };
        }
        const done = outcome.state === "done" ? outcome.data : undefined;
        if (done === undefined) return { result: "problem" };
        if (done.result === "FAIL") {
          say({ tone: "danger", what: `${code} has been taken out of service: it failed its pre-use check.`, todo: "Choose another unit. Tell your lead what was wrong." });
          return { result: "FAIL", failedItemCodes: done.failed_item_codes };
        }
        const next = await signOnTo(code);
        return { result: "PASS", signedOn: next === "signed-on" };
      }),
    [run, api, say, signOnTo],
  );

  /** Ends the session by its id: saved if the network is down, so a reload or a lost answer reuses the key. */
  const endSession = useCallback(
    async (s: ActiveSession): Promise<EquipmentResult> => {
      const outcome = await api.signOff(s.sessionId, s.unitCode);
      if (outcome.state === "queued") {
        clearSession(s.sessionId);
        say(describeQueued("sign-off", outcome.reason));
        return { ok: false, queued: true };
      }
      if (outcome.state === "problem") {
        if (problemCode(outcome.problem) === "not-found") {
          clearSession(s.sessionId);
          say(SIGN_OFF_UNKNOWN);
          return { ok: true, queued: false };
        }
        say(describeEquipmentProblem(outcome.problem));
        return NO;
      }
      clearSession(s.sessionId);
      say({ tone: "success", what: `Signed off ${unitLabel(s)}.`, todo: "Sign on to a unit when you need one." });
      return { ok: true, queued: false };
    },
    [api, say, clearSession],
  );

  const signOff = useCallback(
    (): Promise<EquipmentResult> =>
      run("sign-off", async () => {
        const s = latest.current.session;
        return s === null ? { ok: true, queued: false } : endSession(s);
      }),
    [run, endSession],
  );

  const reportDefect = useCallback(
    (): Promise<EquipmentResult> =>
      run("defect", async () => {
        const s = latest.current.session;
        if (s === null) return NO;
        const outcome = await api.reportDefect(s.site, s.unitCode, s.sessionId);
        if (outcome.state === "queued") {
          say(describeQueued("defect report", outcome.reason));
          return { ok: false, queued: true };
        }
        if (outcome.state === "problem") {
          // A unit that is not in use has no session of ours to end: the sign-on is gone already.
          if (["illegal-transition", "not-found"].includes(problemCode(outcome.problem))) clearSession(s.sessionId);
          say(describeEquipmentProblem(outcome.problem));
          return NO;
        }
        clearSession(s.sessionId);
        say({ tone: "warning", what: `${s.unitCode} is out of service and you are signed off it.`, todo: "Choose another unit if you need one." });
        return { ok: true, queued: false };
      }),
    [run, api, say, clearSession],
  );

  // A saved sign-off or defect report answered on a replay (a dead network, a reload): said here, always, and the session it ended is dropped.
  useEffect(
    () =>
      runner.onSettled((entry, outcome) => {
        if (!entry.path.startsWith(`${EQUIPMENT_BASE}/`)) return false;
        const m = describeEquipmentSettled(entry, outcome);
        if (m !== null) say(m);
        const gone = outcome.state === "done" || (outcome.state === "problem" && ["not-found", "illegal-transition"].includes(problemCode(outcome.problem)));
        if (gone && entry.meta.sessionId !== undefined) clearSession(entry.meta.sessionId);
        return true;
      }),
    [runner, say, clearSession],
  );

  // A session this device holds that no longer matches the station (re-registered, another badge): end it on the server, by its id.
  const session = state.session;
  const stale = session !== null && (station === null || station.id !== session.stationId || occupantId !== session.associateId);
  const staleId = stale ? session.sessionId : null;
  useEffect(() => {
    const s = latest.current.session;
    if (staleId === null || s === null) return;
    void endSession(s);
  }, [staleId, endSession]);

  // After a reload: is the sign-on still on record? Only asked when this device holds one.
  const heldId = session?.sessionId ?? null;
  useEffect(() => {
    const s = latest.current.session;
    if (heldId === null || s === null) return;
    let live = true;
    void equipmentReads.getSession(heldId, fetchFn()).then((r) => {
      if (!live) return;
      const ended = r.state === "done" ? r.data.status === "ENDED" : r.state === "problem" && problemCode(r.problem) === "not-found";
      if (!ended) return;
      clearSession(heldId);
      say({ tone: "info", what: `You are no longer signed on to ${s.unitCode}.`, todo: "Sign on again if you still need a unit." });
    });
    return () => {
      live = false;
    };
  }, [heldId, fetchFn, clearSession, say]);

  // The station says the task is gone (renew or complete answered `task-not-claimed`): if the sign-on ended, say that is why.
  useEffect(() => {
    const s = latest.current.session;
    if (stationNotice?.what !== TASK_GONE || s === null) return;
    void equipmentReads.getSession(s.sessionId, fetchFn()).then((r) => {
      if (r.state !== "done" || r.data.status !== "ENDED") return;
      clearSession(s.sessionId);
      say({
        tone: "warning",
        what: `Your task went back to the pool because ${endedSessionText(r.data.ended_reason, s.unitCode)}.`,
        todo: "Sign on to a suitable unit, then pull work again.",
      });
    });
  }, [stationNotice?.id, stationNotice?.what, fetchFn, clearSession, say]);

  // A refused claim right after a sign-on may be the sign-on event not applied yet: one more ask, 3 s later, a NEW claim with a NEW key.
  useEffect(() => {
    const s = latest.current.session;
    const type = lastPull.current;
    if (stationNotice?.what !== EQUIPMENT_REQUIRED || s === null || type === null || clock() - s.signedOnAt > RE_ASK_WINDOW_MS) return;
    if (reAsked.current === s.sessionId) return;
    const timer = setTimeout(() => {
      const now = latest.current;
      if (now.held !== null || now.session?.sessionId !== s.sessionId) return;
      reAsked.current = s.sessionId;
      void now.claimNext(type);
    }, RE_ASK_AFTER_MS);
    return () => clearTimeout(timer);
  }, [stationNotice?.id, stationNotice?.what, clock]);

  const value = useMemo<EquipmentApi>(
    () => ({
      site,
      siteFromStation: stationSite !== null,
      setSite: (next) => setState((s) => ({ ...s, site: next.trim() === "" ? null : next.trim() })),
      session,
      busy,
      notice,
      dismissNotice: () => setNotice(null),
      chooseUnit,
      submitInspection,
      signOff,
      reportDefect,
      rememberPull: (type) => {
        lastPull.current = type;
      },
    }),
    [site, stationSite, session, busy, notice, chooseUnit, submitInspection, signOff, reportDefect],
  );

  return <EquipmentContext value={value}>{children}</EquipmentContext>;
}
