import type { Checklist, EquipmentType, EquipmentUnit, InspectionRecorded, Session } from "../api/equipmentManagement";
import type { Station } from "../api/fulfillmentExecution";
import { EQUIPMENT_KEY, type EquipmentPersisted } from "../features/equipment/equipmentState";
import type { MemoryStore } from "../lib/storage";
import { jsonResponse } from "./fetchStub";

export const EB = "/api/equipment-management";
export const EQ_ERRORS = "https://errors.equipment-management.warehouse-systems.dev";
export const SITE = "WH1";
export const unitUrl = (code: string, site = SITE) => `${EB}/sites/${site}/equipment-units/${code}`;

export const unit = (over: Partial<EquipmentUnit> = {}): EquipmentUnit => ({
  unit_id: "0194f3c2-7b1a-7c3e-8a5d-000000000001", site: SITE, unit_code: "PJ-01", type_code: "pallet-jack", status: "AVAILABLE", version: 1, ...over,
});

export const palletJack: EquipmentType = {
  code: "pallet-jack", name: "Pallet jack", class: "MOBILE_AID", capabilities: ["access:FLOOR", "equip:pallet-jack", "hu:pallet"], requires_pre_use_check: false, version: 1,
};
export const reachTruck: EquipmentType = {
  code: "reach-truck", name: "Reach truck", class: "POWERED_TRUCK", capabilities: ["access:LIFT_HIGH", "equip:reach-truck", "hu:pallet"],
  requires_pre_use_check: true, checklist_template_id: "pre-use", checklist_template_version: 1, version: 1,
};

export const checklist: Checklist = {
  template_id: "pre-use", version: 1, title: "Pre-use check", published_at: "2026-12-20T12:00:00Z",
  items: [
    { item_code: "horn", text: "The horn sounds", required: true, allow_not_applicable: false },
    { item_code: "brakes", text: "The brakes hold", required: true, allow_not_applicable: true },
    { item_code: "mirror", text: "The mirror is clean", required: false, allow_not_applicable: true },
  ],
};

export const session = (over: Partial<Session> = {}): Session => ({
  session_id: "0194f3c2-7b1a-7c3e-aa5d-000000000001", unit_id: "0194f3c2-7b1a-7c3e-8a5d-000000000001", site: SITE, unit_code: "PJ-01", type_code: "pallet-jack",
  associate_id: "worker-42", station_id: "station-1", capabilities: ["access:FLOOR", "equip:pallet-jack"], status: "ACTIVE", started_at: "2026-12-20T12:00:00Z", version: 1, ...over,
});

export const inspection = (over: Partial<InspectionRecorded> = {}): InspectionRecorded => ({
  inspection_id: "0194f3c2-7b1a-7c3e-9a5d-000000000001", unit_code: "RT-01", result: "PASS", failed_item_codes: [], advisory_item_codes: [],
  unit_status: "AVAILABLE", valid_until: "2026-12-20T20:00:00Z", ...over,
});

export function eqProblem(status: number, slug: string, title = "Service title", extra: Record<string, unknown> = {}): Response {
  return new Response(JSON.stringify({ type: `${EQ_ERRORS}/${slug}`, title, status, detail: "usecases: engineer wording", instance: "/x", ...extra }), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });
}

export const page = <T>(items: T[]) => jsonResponse(200, { items, nextCursor: "" });

/** An occupied station whose location code names the site WH1. */
export const STATION_WH1: Station = { id: "station-1", capabilities: ["pick"], occupied: true, locationCode: "WH1-STOR-AMB-A07-01-01-A" };

/** What a previous page load would have persisted: the site typed on this device and the session held. */
export function seedEquipment(store: MemoryStore, state: Partial<EquipmentPersisted>): void {
  store.setItem(EQUIPMENT_KEY, JSON.stringify({ site: state.site ?? null, session: state.session ?? null }));
}

export const SESSION_ID = "0194f3c2-7b1a-7c3e-aa5d-000000000001";
export const HELD_SESSION = {
  sessionId: SESSION_ID, site: SITE, unitCode: "PJ-01", typeCode: "pallet-jack", typeName: "Pallet jack", stationId: "station-1", associateId: "worker-42", signedOnAt: Date.now(),
};
