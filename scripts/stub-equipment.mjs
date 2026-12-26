// In-memory stand-in for equipment-management's REST API (apis/openapi.yaml on its develop), for scripts/stub-api.mjs.
// Same rules as the rest of the stub: shapes, enums and problem slugs are the OpenAPI's; behaviour is the smallest
// that lets the sign-on card, the pre-use checklist, the defect report and the sign-off run a whole shift.
//
// Site WH1. Types: reach-truck (a powered truck: pre-use check required, checklist pre-use v1, grants access:LIFT_HIGH
// and hu:pallet) and pallet-jack (no check, grants access:FLOOR and hu:pallet). Units: RT-01 reach truck awaiting its
// pre-use check, PJ-01 and PJ-02 pallet jacks available, CH-01 a pallet jack charging, RT-99 a reach truck out of
// service for repair. The site's pre-use gate is on: a reach truck is signed on to only after a PASS, which holds 8 h.
// Checklist pre-use v1: horn (required), brakes (required, not applicable allowed), mirror (optional, not applicable allowed).
//
// Answers are the producer's: a unit that cannot be signed on to is 409 unit-out-of-service / unit-in-use /
// unit-not-available / inspection-required, an associate on another unit 409 associate-already-signed-on. A FAILED
// inspection is a 201 with result FAIL and the unit goes out of service; a defect report ends the session
// (UNIT_OUT_OF_SERVICE). A sign-off of an ended session answers 200 as stored; it never answers 409.
//
// Test control (not part of the real API):
//   POST /__stub/equipment-unit  {"unit":"PJ-01","status":"OUT_OF_SERVICE","reason":"REPAIR"}  sets a unit's state; a unit in use that
//                                leaves service ends its session, like the real service, and the task the associate held for it
//                                goes back to the pool (see stub-api.mjs).
export const EQUIPMENT = "/api/equipment-management";
const ERR = "https://errors.equipment-management.warehouse-systems.dev";
const SITE = "WH1";
const PASS_HOURS = 8;
const TYPES = [
  { code: "pallet-jack", name: "Pallet jack", class: "MOBILE_AID", capabilities: ["access:FLOOR", "equip:pallet-jack", "hu:pallet"], limits: { max_load_kg: 2000, positions: 2 }, requires_pre_use_check: false, version: 1 },
  {
    code: "reach-truck", name: "Reach truck", class: "POWERED_TRUCK", capabilities: ["access:LIFT_HIGH", "equip:reach-truck", "hu:pallet"], limits: { max_load_kg: 2500, max_lift_height_m: 9.5, positions: 1 },
    licence_qualification: "reach-truck", requires_pre_use_check: true, checklist_template_id: "pre-use", checklist_template_version: 1, version: 1,
  },
];
const CHECKLIST = {
  template_id: "pre-use", version: 1, title: "Pre-use check", published_at: "2026-12-20T12:00:00Z",
  items: [
    { item_code: "horn", text: "The horn sounds", required: true, allow_not_applicable: false },
    { item_code: "brakes", text: "The brakes hold", required: true, allow_not_applicable: true },
    { item_code: "mirror", text: "The mirror is clean", required: false, allow_not_applicable: true },
  ],
};
const ANSWERS = ["OK", "DEFECT", "NOT_APPLICABLE"];
const STATUSES = ["AVAILABLE", "AWAITING_INSPECTION", "IN_USE", "CHARGING", "OUT_OF_SERVICE"];
const uuid = (kind, n) => `0194f3c2-7b1a-7c3e-${kind}-${String(n).padStart(12, "0")}`;

export function createEquipmentStub({ send, onSessionEnded }) {
  let units, sessions, seq;
  const iso = (ms = Date.now()) => new Date(ms).toISOString();
  const problem = (res, status, slug, title, path) => send(res, status, { type: `${ERR}/${slug}`, title, status, detail: title, instance: path });

  function reset() {
    seq = 0;
    sessions = [];
    units = [];
    const add = (unit_code, type_code, status, extra = {}) => units.push({ unit_id: uuid("8a5d", ++seq), site: SITE, unit_code, type_code, status, version: 1, ...extra });
    add("RT-01", "reach-truck", "AWAITING_INSPECTION");
    add("PJ-01", "pallet-jack", "AVAILABLE");
    add("PJ-02", "pallet-jack", "AVAILABLE");
    add("CH-01", "pallet-jack", "CHARGING");
    add("RT-99", "reach-truck", "OUT_OF_SERVICE", { out_of_service: { reason: "REPAIR", since: "2026-12-20T12:00:00Z" } });
  }

  const typeOf = (u) => TYPES.find((t) => t.code === u.type_code);
  const find = (site, code) => units.find((u) => u.site === site && u.unit_code === code);
  const active = (u) => sessions.find((s) => s.unit_code === u.unit_code && s.status === "ACTIVE");
  const view = (u) => {
    const { pass_until, ...rest } = u;
    return { ...rest, ...(pass_until && pass_until > Date.now() ? { inspection_valid_until: iso(pass_until) } : {}) };
  };
  const touch = (u, change) => Object.assign(u, change, { version: u.version + 1 });

  /** What the associate's active session grants (`access:`, `hu:` and `equip:` capabilities); [] when signed on to nothing. */
  function grantsOf(associateId) {
    return sessions.find((s) => s.associate_id === associateId && s.status === "ACTIVE")?.capabilities ?? [];
  }

  function end(session, reason) {
    Object.assign(session, { status: "ENDED", ended_at: iso(), ended_reason: reason, version: session.version + 1 });
    onSessionEnded?.(session.associate_id);
  }

  function signOn(res, u, body, path) {
    const extra = Object.keys(body ?? {}).filter((k) => !["associate_id", "station_id"].includes(k));
    if (extra.length > 0) return problem(res, 400, "malformed-request-body", "The request body is malformed", path);
    const who = body?.associate_id;
    if (typeof who !== "string" || who === "") return problem(res, 422, "invalid-associate-id", "The associate id is not valid", path);
    const live = active(u);
    if (live?.associate_id === who) return send(res, 200, live);
    if (u.status === "OUT_OF_SERVICE") return problem(res, 409, "unit-out-of-service", "The unit is out of service", path);
    if (u.status === "IN_USE") return problem(res, 409, "unit-in-use", "The unit is in use", path);
    if (u.status === "CHARGING") return problem(res, 409, "unit-not-available", "The unit is not available", path);
    const type = typeOf(u);
    if (u.status === "AWAITING_INSPECTION" || (type.requires_pre_use_check && !(u.pass_until > Date.now()))) {
      return send(res, 409, { type: `${ERR}/inspection-required`, title: "A fresh pre-use inspection is required", status: 409, detail: "a pre-use inspection is required", instance: path, ...(u.pass_until ? { inspection_valid_until: iso(u.pass_until) } : {}) });
    }
    if (sessions.some((s) => s.associate_id === who && s.status === "ACTIVE")) return problem(res, 409, "associate-already-signed-on", "The associate is signed on to another unit", path);
    const session = {
      session_id: uuid("aa5d", ++seq), unit_id: u.unit_id, site: u.site, unit_code: u.unit_code, type_code: u.type_code, associate_id: who,
      ...(typeof body.station_id === "string" ? { station_id: body.station_id } : {}), capabilities: type.capabilities,
      limits: { max_load_kg: type.limits.max_load_kg, positions: type.limits.positions }, status: "ACTIVE", started_at: iso(), version: 1,
    };
    sessions.push(session);
    touch(u, { status: "IN_USE" });
    return send(res, 201, session, { Location: `/equipment-sessions/${session.session_id}` });
  }

  function inspect(res, u, body, path) {
    const type = typeOf(u);
    if (!type.requires_pre_use_check) return problem(res, 409, "inspection-not-required", "The type needs no pre-use check", path);
    if (u.status === "OUT_OF_SERVICE") return problem(res, 409, "unit-out-of-service", "The unit is out of service", path);
    if (u.status === "IN_USE") return problem(res, 409, "unit-in-use", "The unit is in use", path);
    if (u.status === "CHARGING") return problem(res, 409, "unit-not-available", "The unit is not available", path);
    if (typeof body?.associate_id !== "string" || body.associate_id === "") return problem(res, 422, "invalid-associate-id", "The associate id is not valid", path);
    if (body.template_version !== type.checklist_template_version) return problem(res, 409, "template-version-stale", "The checklist version is not the one the type pins", path);
    const answers = body.answers ?? {};
    for (const [code, answer] of Object.entries(answers)) {
      const item = CHECKLIST.items.find((i) => i.item_code === code);
      if (!item) return problem(res, 422, "unknown-item", "An answer names an item the checklist does not have", path);
      if (!ANSWERS.includes(answer)) return problem(res, 422, "invalid-answer", "An answer is not OK, DEFECT or NOT_APPLICABLE", path);
      if (answer === "NOT_APPLICABLE" && !item.allow_not_applicable) return problem(res, 422, "not-applicable-not-allowed", "Not applicable is not allowed for this item", path);
    }
    if (CHECKLIST.items.some((i) => i.required && answers[i.item_code] === undefined)) return problem(res, 422, "required-item-unanswered", "A required item is not answered", path);
    const failed = CHECKLIST.items.filter((i) => i.required && answers[i.item_code] === "DEFECT").map((i) => i.item_code).sort();
    const advisory = CHECKLIST.items.filter((i) => !i.required && answers[i.item_code] === "DEFECT").map((i) => i.item_code).sort();
    const pass = failed.length === 0;
    if (pass) touch(u, { status: "AVAILABLE", last_pass_at: iso(), pass_until: Date.now() + PASS_HOURS * 3_600_000, out_of_service: undefined });
    else touch(u, { status: "OUT_OF_SERVICE", out_of_service: { reason: "FAILED_INSPECTION", since: iso() }, pass_until: undefined });
    const recorded = {
      inspection_id: uuid("9a5d", ++seq), unit_id: u.unit_id, site: u.site, template_id: CHECKLIST.template_id, template_version: CHECKLIST.version, associate_id: body.associate_id, answers,
      result: pass ? "PASS" : "FAIL", failed_item_codes: failed, advisory_item_codes: advisory, recorded_at: iso(), unit_code: u.unit_code, unit_status: u.status, unit_version: u.version,
      ...(pass ? { valid_until: iso(u.pass_until) } : {}),
    };
    return send(res, 201, recorded, { Location: `/equipment-inspections/${recorded.inspection_id}` });
  }

  function defect(res, u, path) {
    const live = active(u);
    if (u.status !== "IN_USE" || !live) return problem(res, 409, "illegal-transition", "The unit's status does not allow this command", path);
    end(live, "UNIT_OUT_OF_SERVICE");
    touch(u, { status: "OUT_OF_SERVICE", out_of_service: { reason: "DEFECT_REPORTED", since: iso() }, pass_until: undefined });
    return send(res, 200, view(u));
  }

  const page = (items, query) => ({ items: items.slice(0, Number(query.get("limit") ?? 100)) });

  function handle(path, method, body, res, query = new URLSearchParams()) {
    const rest = path.slice(EQUIPMENT.length);
    let m;
    if (method === "GET" && rest === "/equipment-types") return send(res, 200, page(TYPES, query));
    if (method === "GET" && (m = rest.match(/^\/equipment-types\/([^/]+)$/))) {
      const t = TYPES.find((x) => x.code === decodeURIComponent(m[1]));
      return t ? send(res, 200, t) : problem(res, 404, "not-found", "Not found", path);
    }
    if (method === "GET" && (m = rest.match(/^\/equipment-checklist-templates\/([^/]+)\/versions\/([^/]+)$/))) {
      return decodeURIComponent(m[1]) === CHECKLIST.template_id && m[2] === "1" ? send(res, 200, CHECKLIST) : problem(res, 404, "not-found", "Not found", path);
    }
    if (method === "GET" && (m = rest.match(/^\/equipment-sessions\/([^/]+)$/))) {
      const s = sessions.find((x) => x.session_id === decodeURIComponent(m[1]));
      return s ? send(res, 200, s) : problem(res, 404, "not-found", "Not found", path);
    }
    if (method === "POST" && (m = rest.match(/^\/equipment-sessions\/([^/]+)\/sign-offs$/))) {
      const s = sessions.find((x) => x.session_id === decodeURIComponent(m[1]));
      if (!s) return problem(res, 404, "not-found", "Not found", path);
      const reason = body?.reason_code ?? "OPERATOR";
      if (!["OPERATOR", "SUPERVISOR"].includes(reason)) return problem(res, 422, "invalid-reason-code", "The sign-off reason is not one a person may name", path);
      if (s.status === "ACTIVE") {
        end(s, reason);
        const u = find(s.site, s.unit_code);
        if (u && u.status === "IN_USE") touch(u, { status: "AVAILABLE" });
      }
      return send(res, 200, s);
    }
    if (method === "GET" && (m = rest.match(/^\/sites\/([^/]+)\/equipment-sessions$/))) {
      const site = decodeURIComponent(m[1]);
      const want = (name, value) => !query.get(name) || query.get(name) === value;
      const items = sessions.filter((s) => s.site === site && want("status", s.status) && want("associate_id", s.associate_id) && want("unit_code", s.unit_code));
      return send(res, 200, page([...items].reverse(), query));
    }
    if (method === "GET" && (m = rest.match(/^\/sites\/([^/]+)\/equipment-units$/))) {
      const site = decodeURIComponent(m[1]);
      const status = query.get("status");
      if (status && !STATUSES.includes(status)) return problem(res, 400, "invalid-query", "The query is invalid", path);
      const items = units.filter((u) => u.site === site && (!status || u.status === status) && (!query.get("type") || u.type_code === query.get("type")));
      return send(res, 200, page(items.map(view), query));
    }
    if ((m = rest.match(/^\/sites\/([^/]+)\/equipment-units\/([^/]+)(?:\/(sessions|inspections|defect-reports))?$/))) {
      const u = find(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
      if (!u) return problem(res, 404, "not-found", "Not found", path);
      const sub = m[3];
      if (method === "GET" && sub === undefined) return send(res, 200, view(u));
      if (method === "POST" && sub === "sessions") return signOn(res, u, body, path);
      if (method === "POST" && sub === "inspections") return inspect(res, u, body, path);
      if (method === "POST" && sub === "defect-reports") return defect(res, u, path);
    }
    return problem(res, 404, "not-found", "No such route", path);
  }

  /** Test controls under /__stub/. Returns false when the path is not an equipment control. */
  function control(path, body, res) {
    if (path !== "/__stub/equipment-unit") return false;
    const u = find(SITE, body?.unit);
    if (!u || !STATUSES.includes(body?.status)) return (send(res, 400, { error: "unit and status are required" }), true);
    const live = active(u);
    if (live && body.status !== "IN_USE") end(live, body.status === "OUT_OF_SERVICE" ? "UNIT_OUT_OF_SERVICE" : "SESSION_EXPIRED");
    touch(u, { status: body.status, out_of_service: body.status === "OUT_OF_SERVICE" ? { reason: body.reason ?? "REPAIR", since: iso() } : undefined });
    send(res, 200, view(u));
    return true;
  }

  reset();
  return { handle, reset, control, grantsOf };
}
