import type { CommandRunner, Outcome } from "../lib/commands";
import { getJson } from "./inboundReceiving";
import { listAll } from "./yardManagement";

/**
 * equipment-management, as far as sign-on, the pre-use check, the defect report and sign-off need it. Shapes, enum
 * values and error slugs are taken from the service's apis/openapi.yaml (see docs/docs/ecosystem/api-contract.md);
 * the member names are the producer's own (snake_case), never renamed here.
 *
 * Network rule: the page's own origin, path /api/equipment-management/..., which Kong routes. Never a service URL,
 * never a port, never another host. (Kong does not route it everywhere yet: until it does the live path answers 404.)
 */
export const EQUIPMENT_BASE = "/api/equipment-management";

export const UNIT_STATUSES = ["AVAILABLE", "AWAITING_INSPECTION", "IN_USE", "CHARGING", "OUT_OF_SERVICE"] as const;
export type UnitStatus = (typeof UNIT_STATUSES)[number];
/** `OutOfServiceReason` of the spec: a person names the first four, the system sets the other two. */
export const OUT_OF_SERVICE_REASONS = ["FAILED_INSPECTION", "DEFECT_REPORTED", "REPAIR", "DAMAGE", "MAINTENANCE", "OTHER"] as const;
export type OutOfServiceReason = (typeof OUT_OF_SERVICE_REASONS)[number];
/** `Answer` of the spec: a code per checklist item, never text. */
export const ANSWERS = ["OK", "DEFECT", "NOT_APPLICABLE"] as const;
export type Answer = (typeof ANSWERS)[number];
export const SESSION_END_REASONS = ["OPERATOR", "SUPERVISOR", "SESSION_EXPIRED", "LICENCE_REVOKED", "LICENCE_EXPIRED", "UNIT_OUT_OF_SERVICE"] as const;
export type SessionEndReason = (typeof SESSION_END_REASONS)[number];

export interface EquipmentUnit {
  unit_id: string;
  site: string;
  unit_code: string;
  type_code: string;
  /** The service may add a status before this client learns it: read it through `unitStatusText`. */
  status: UnitStatus | (string & {});
  out_of_service?: { reason: OutOfServiceReason | (string & {}); since: string };
  last_pass_at?: string;
  inspection_valid_until?: string;
  version: number;
}

export interface EquipmentType {
  code: string;
  name: string;
  class: string;
  capabilities: string[];
  requires_pre_use_check?: boolean;
  checklist_template_id?: string;
  checklist_template_version?: number;
  version: number;
}

export interface ChecklistItem {
  item_code: string;
  text: string;
  required: boolean;
  allow_not_applicable: boolean;
}

export interface Checklist {
  template_id: string;
  version: number;
  title: string;
  items: ChecklistItem[];
  published_at: string;
}

export interface Session {
  session_id: string;
  unit_id: string;
  site: string;
  unit_code: string;
  type_code: string;
  associate_id: string;
  station_id?: string;
  capabilities: string[];
  status: "ACTIVE" | "ENDED" | (string & {});
  started_at: string;
  ended_at?: string;
  ended_reason?: SessionEndReason | (string & {});
  version: number;
}

/** 201 body of POST .../inspections. A FAIL is a successful record: the unit is out of service. */
export interface InspectionRecorded {
  inspection_id: string;
  unit_code: string;
  result: "PASS" | "FAIL";
  failed_item_codes: string[];
  advisory_item_codes: string[];
  unit_status: UnitStatus | (string & {});
  valid_until?: string;
}

export interface InspectionRequest {
  associate_id: string;
  template_version: number;
  answers: Record<string, Answer>;
}

const seg = encodeURIComponent;
const unitPath = (site: string, code: string) => `${EQUIPMENT_BASE}/sites/${seg(site)}/equipment-units/${seg(code)}`;

/**
 * Command builders. Sign-on and the inspection depend on live state and are online-only (`persist: false`): a fresh
 * random key per submission, never stored, offline gives `unsent`. Sign-off and the defect report are facts that
 * must survive a dead network: persisted, named by `dedupeId`, so a second tap or a reload reuses the key. No key is
 * ever derived from a person, a unit or a station.
 */
export function equipmentManagementApi(runner: CommandRunner) {
  return {
    signOn(site: string, unitCode: string, associateId: string, stationId?: string): Promise<Outcome<Session>> {
      return runner.submit<Session>({
        kind: "equipment-sign-on",
        path: `${unitPath(site, unitCode)}/sessions`,
        body: { associate_id: associateId, ...(stationId === undefined ? {} : { station_id: stationId }) },
        persist: false,
        meta: { site, unitCode },
      });
    },

    submitInspection(site: string, unitCode: string, body: InspectionRequest): Promise<Outcome<InspectionRecorded>> {
      return runner.submit<InspectionRecorded>({
        kind: "equipment-inspection",
        path: `${unitPath(site, unitCode)}/inspections`,
        body,
        persist: false,
        meta: { site, unitCode },
      });
    },

    /** Addressed by the session: a replay hours later can only end THAT session. The producer answers an ended one as stored. */
    signOff(sessionId: string, unitCode: string): Promise<Outcome<Session>> {
      return runner.submit<Session>({
        kind: "equipment-sign-off",
        path: `${EQUIPMENT_BASE}/equipment-sessions/${seg(sessionId)}/sign-offs`,
        dedupeId: `equipment-sign-off:${sessionId}`,
        meta: { sessionId, unitCode },
      });
    },

    /** Takes the unit in use out of service and ends its session. Takes no body: the producer fixes the reason. */
    reportDefect(site: string, unitCode: string, sessionId?: string): Promise<Outcome<EquipmentUnit>> {
      return runner.submit<EquipmentUnit>({
        kind: "equipment-defect",
        path: `${unitPath(site, unitCode)}/defect-reports`,
        dedupeId: `equipment-defect:${site}:${unitCode}`,
        meta: { site, unitCode, ...(sessionId === undefined ? {} : { sessionId }) },
      });
    },
  };
}

export type EquipmentManagementApi = ReturnType<typeof equipmentManagementApi>;

/** Plain GETs (reads are not commands: no key, no outbox). Failures never throw. */
export const equipmentReads = {
  getUnit: (site: string, code: string, fetchFn?: typeof fetch) => getJson<EquipmentUnit>(unitPath(site, code), fetchFn),
  listUnits: (site: string, q: { status?: string } = {}, fetchFn?: typeof fetch) =>
    listAll<EquipmentUnit>(`${EQUIPMENT_BASE}/sites/${seg(site)}/equipment-units`, q, fetchFn),
  listTypes: (fetchFn?: typeof fetch) => listAll<EquipmentType>(`${EQUIPMENT_BASE}/equipment-types`, {}, fetchFn),
  getType: (code: string, fetchFn?: typeof fetch) => getJson<EquipmentType>(`${EQUIPMENT_BASE}/equipment-types/${seg(code)}`, fetchFn),
  getChecklist: (templateId: string, version: number, fetchFn?: typeof fetch) =>
    getJson<Checklist>(`${EQUIPMENT_BASE}/equipment-checklist-templates/${seg(templateId)}/versions/${version}`, fetchFn),
  getSession: (sessionId: string, fetchFn?: typeof fetch) => getJson<Session>(`${EQUIPMENT_BASE}/equipment-sessions/${seg(sessionId)}`, fetchFn),
  /** "What am I signed on to": the associate's active sessions at the site (one associate operates one unit). */
  activeSessions: (site: string, associateId: string, fetchFn?: typeof fetch) =>
    listAll<Session>(`${EQUIPMENT_BASE}/sites/${seg(site)}/equipment-sessions`, { associate_id: associateId, status: "ACTIVE" }, fetchFn),
};
