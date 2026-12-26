import { createContext, use } from "react";
import type { Message } from "../../api/problemMessages";
import type { TaskType } from "../../api/fulfillmentExecution";
import type { Checklist, Answer } from "../../api/equipmentManagement";
import { isRecord } from "../../lib/own";

export const EQUIPMENT_KEY = "wfc.equipment.v1";
/** A refused claim right after a sign-on may only be the sign-on event not applied yet: ask again once, this long after. */
export const RE_ASK_AFTER_MS = 3_000;
/** ...and only when the sign-on is younger than this. */
export const RE_ASK_WINDOW_MS = 30_000;

/** The sign-on this device holds. Opaque ids only: the badge id is the one the station state already stores. */
export interface ActiveSession {
  sessionId: string;
  site: string;
  unitCode: string;
  typeCode: string;
  /** The type's own name, from the producer (best effort: absent when the read failed). */
  typeName?: string;
  stationId: string;
  associateId: string;
  /** Local clock, epoch ms. */
  signedOnAt: number;
}

export interface EquipmentPersisted {
  /** The site the operator typed for a station whose location code names none. */
  site: string | null;
  session: ActiveSession | null;
}

export interface EquipmentNoticeState extends Message {
  id: number;
}

export interface EquipmentResult {
  /** The service answered with success. */
  ok: boolean;
  /** Saved on this device; will be sent when the connection is back. */
  queued: boolean;
}

/** What choosing a unit led to: it is signed on, the checklist is next, or nothing changed (the notice says why). */
export type ChooseResult = "signed-on" | "inspect" | "stay";

export type InspectionResult =
  | { result: "PASS"; signedOn: boolean }
  | { result: "FAIL"; failedItemCodes: string[] }
  /** The checklist changed under the operator: load it again. */
  | { result: "reload" }
  | { result: "unsent" }
  | { result: "problem" };

export interface EquipmentApi {
  /** The site every equipment call is scoped to: the station's, else the one typed on this device. */
  site: string | null;
  /** True when the site came from the station's location code, so the operator is never asked for it. */
  siteFromStation: boolean;
  setSite(site: string): void;
  session: ActiveSession | null;
  /** The name of the action in flight. */
  busy: string | null;
  notice: EquipmentNoticeState | null;
  dismissNotice(): void;
  /** Reads the unit and goes on by its status: signs on, sends the operator to its checklist, or says why not. */
  chooseUnit(code: string): Promise<ChooseResult>;
  /** The operator's answers to a checklist. A PASS signs on at once. */
  submitInspection(code: string, checklist: Checklist, answers: Record<string, Answer>): Promise<InspectionResult>;
  signOff(): Promise<EquipmentResult>;
  reportDefect(): Promise<EquipmentResult>;
  /** The task type the operator asked for last, so one more ask can follow a refusal right after sign-on. */
  rememberPull(type: TaskType): void;
}

export const EquipmentContext = createContext<EquipmentApi | null>(null);

export function useEquipment(): EquipmentApi {
  const ctx = use(EquipmentContext);
  if (ctx === null) throw new Error("useEquipment outside <EquipmentProvider>");
  return ctx;
}

const text = (v: unknown): v is string => typeof v === "string" && v !== "";

export function loadEquipment(raw: string | null): EquipmentPersisted {
  const empty: EquipmentPersisted = { site: null, session: null };
  if (raw === null) return empty;
  try {
    const v: unknown = JSON.parse(raw);
    if (!isRecord(v)) return empty;
    const s = v.session;
    const session =
      isRecord(s) && text(s.sessionId) && text(s.site) && text(s.unitCode) && text(s.typeCode) && text(s.stationId) && text(s.associateId) && typeof s.signedOnAt === "number"
        ? { sessionId: s.sessionId, site: s.site, unitCode: s.unitCode, typeCode: s.typeCode, ...(text(s.typeName) ? { typeName: s.typeName } : {}), stationId: s.stationId, associateId: s.associateId, signedOnAt: s.signedOnAt }
        : null;
    return { site: text(v.site) ? v.site : null, session };
  } catch {
    return empty;
  }
}

/** "RT-01 (Reach truck)", or just the code when the type's name is not known. */
export function unitLabel(session: Pick<ActiveSession, "unitCode" | "typeName">): string {
  return session.typeName === undefined ? session.unitCode : `${session.unitCode} (${session.typeName})`;
}
