import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { buildCheckIn, buildReject, bringsTrailers, type CheckInDraft, type TrailerDraft } from "./checkInRules";
import { LOAD_STATES, PURPOSES, REJECTION_REASONS, SEAL_CLASSES, TRAILER_KINDS, type CheckInRequest, type TrailerIn } from "../../api/yardManagement";
import { fcParams } from "../../test/fastCheck";

const pad = fc.stringMatching(/^[ \t]{0,3}$/);
const text = (re: RegExp) => fc.stringMatching(re);
const plate = text(/^[A-Z0-9]{3,10}$/);
const scac = text(/^[A-Z]{2,4}$/);
const unit = text(/^[A-Z]{4}[0-9]{6}$/);
const optional = <T>(a: fc.Arbitrary<T>) => fc.option(a, { nil: undefined });

const trailerIn: fc.Arbitrary<TrailerIn> = fc
  .record({ unitNumber: unit, kind: fc.constantFrom(...TRAILER_KINDS), loadState: fc.constantFrom(...LOAD_STATES), sealNumber: optional(text(/^[0-9]{4,8}$/)), sealClass: optional(fc.constantFrom(...SEAL_CLASSES)) })
  .map((t) => ({ unitNumber: t.unitNumber, kind: t.kind, loadState: t.loadState, ...(t.sealNumber === undefined ? {} : { sealNumber: t.sealNumber, ...(t.sealClass === undefined ? {} : { sealClass: t.sealClass }) }) }));

/** A request the gate clerk could legitimately have typed: appointment => exactly one trailer, bobtail/pickup => none. */
const request: fc.Arbitrary<CheckInRequest> = fc
  .record({ siteId: text(/^[A-Z0-9-]{2,8}$/), carrier: text(/^[A-Za-z][A-Za-z ]{1,30}$/).map((s) => s.trim()).filter((s) => s.length > 1), tractorPlate: plate, carrierScac: optional(scac), driverRef: optional(text(/^[a-z0-9-]{3,12}$/)), appointmentId: optional(text(/^APT-[0-9]{3,6}$/)), purpose: fc.constantFrom(...PURPOSES), trailers: fc.array(trailerIn, { maxLength: 3 }) })
  .map((r) => {
    const trailers = bringsTrailers(r.purpose) ? (r.appointmentId === undefined ? (r.trailers.length === 0 ? [] : r.trailers) : r.trailers.slice(0, 1)) : [];
    return { ...r, trailers };
  })
  .filter((r) => !bringsTrailers(r.purpose) || (r.trailers.length > 0 && (r.appointmentId === undefined || r.trailers.length === 1)) )
  .filter((r) => new Set(r.trailers.map((t) => t.unitNumber.toLowerCase())).size === r.trailers.length)
  .map((r) => {
    const { trailers, carrierScac, driverRef, appointmentId, ...rest } = r;
    return { ...rest, ...(carrierScac === undefined ? {} : { carrierScac }), ...(driverRef === undefined ? {} : { driverRef }), ...(appointmentId === undefined ? {} : { appointmentId }), ...(bringsTrailers(r.purpose) ? { trailers } : {}) } satisfies CheckInRequest;
  });

/** The form state that produces `req`, with the stray spaces and lower case a real keyboard adds. */
function draftOf(req: CheckInRequest, p: string, lower: boolean): CheckInDraft {
  const trailers: TrailerDraft[] = (req.trailers ?? []).map((t) => ({ unitNumber: `${p}${t.unitNumber}${p}`, kind: t.kind, loadState: t.loadState, sealNumber: t.sealNumber === undefined ? "" : `${p}${t.sealNumber}${p}`, sealClass: t.sealClass ?? "" }));
  return {
    carrier: `${p}${req.carrier}${p}`,
    carrierScac: req.carrierScac === undefined ? "" : lower ? req.carrierScac.toLowerCase() : req.carrierScac,
    tractorPlate: lower ? `${p}${req.tractorPlate.toLowerCase()}${p}` : `${p}${req.tractorPlate}${p}`,
    driverRef: req.driverRef === undefined ? "" : `${p}${req.driverRef}${p}`,
    purpose: req.purpose,
    appointmentId: req.appointmentId === undefined ? "" : `${p}${req.appointmentId}${p}`,
    trailers,
  };
}

describe("buildCheckIn (properties)", () => {
  test.prop([request, pad, fc.boolean()], fcParams())("round trip: the form state of a request builds that same request (trimmed, capitals, no empty optional field)", (req, p, lower) => {
    expect(buildCheckIn(req.siteId, draftOf(req, p, lower))).toEqual({ ok: true, body: req });
  });

  test.prop([request], fcParams())("an accepted body never carries an empty string or a seal class without a seal number", (req) => {
    const built = buildCheckIn(req.siteId, draftOf(req, "", false));
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    for (const v of Object.values(built.body)) if (typeof v === "string") expect(v).not.toBe("");
    for (const t of built.body.trailers ?? []) {
      expect(Object.values(t).every((v) => v !== "")).toBe(true);
      if (t.sealClass !== undefined) expect(t.sealNumber).toBeDefined();
    }
  });

  test.prop([request, fc.constantFrom(SEAL_CLASSES[0], SEAL_CLASSES[1], SEAL_CLASSES[2])], fcParams())("a seal class typed with no seal number is dropped, not sent", (req, sealClass) => {
    fc.pre((req.trailers?.length ?? 0) > 0);
    const draft = draftOf(req, "", false);
    const noSeal = { ...draft, trailers: draft.trailers.map((t) => ({ ...t, sealNumber: "", sealClass })) };
    const built = buildCheckIn(req.siteId, noSeal);
    expect(built.ok).toBe(true);
    if (built.ok) for (const t of built.body.trailers ?? []) expect("sealClass" in t || "sealNumber" in t).toBe(false);
  });

  test.prop([request.filter((r) => (r.trailers?.length ?? 0) > 0), fc.boolean()], fcParams())("the same unit listed twice (any case) is refused", (req, upper) => {
    const draft = draftOf(req, "", false);
    const first = draft.trailers[0] as TrailerDraft;
    const again = { ...first, unitNumber: upper ? first.unitNumber.toUpperCase() : first.unitNumber.toLowerCase() };
    const { appointmentId: _dropped, ...noAppointment } = draft;
    const built = buildCheckIn(req.siteId, { ...noAppointment, appointmentId: "", trailers: [...draft.trailers, again] });
    expect(built).toMatchObject({ ok: false });
  });

  test.prop([request.filter((r) => (r.trailers?.length ?? 0) > 0), trailerIn.filter((t) => t.unitNumber !== "X"), text(/^APT-[0-9]{3,6}$/)], fcParams())(
    "a visit with an appointment brings exactly one trailer: two are refused, so is none",
    (req, extra, appointmentId) => {
      const draft = { ...draftOf(req, "", false), appointmentId };
      const one = { ...draft, trailers: draft.trailers.slice(0, 1) };
      expect(buildCheckIn(req.siteId, one).ok).toBe(true);
      const second: TrailerDraft = { unitNumber: `${extra.unitNumber}Z`, kind: extra.kind, loadState: extra.loadState, sealNumber: "", sealClass: "" };
      expect(buildCheckIn(req.siteId, { ...one, trailers: [...one.trailers, second] }).ok).toBe(false);
      expect(buildCheckIn(req.siteId, { ...one, trailers: [] }).ok).toBe(false);
    },
  );

  const anyDraft: fc.Arbitrary<CheckInDraft> = fc.record({
    carrier: fc.string({ maxLength: 120 }),
    carrierScac: fc.string({ maxLength: 6 }),
    tractorPlate: fc.string({ maxLength: 40 }),
    driverRef: fc.string({ maxLength: 70 }),
    purpose: fc.oneof(fc.constant("" as const), fc.constantFrom(...PURPOSES)),
    appointmentId: fc.string({ maxLength: 70 }),
    trailers: fc.array(fc.record({ unitNumber: fc.string({ maxLength: 70 }), kind: fc.oneof(fc.constant("" as const), fc.constantFrom(...TRAILER_KINDS)), loadState: fc.oneof(fc.constant("" as const), fc.constantFrom(...LOAD_STATES)), sealNumber: fc.string({ maxLength: 70 }), sealClass: fc.oneof(fc.constant("" as const), fc.constantFrom(...SEAL_CLASSES)) }), { maxLength: 4 }),
  });

  test.prop([fc.string({ maxLength: 10 }), anyDraft], fcParams())("never throws, and whatever it accepts obeys the OpenAPI rules; a refusal is a sentence", (siteId, draft) => {
    const built = buildCheckIn(siteId, draft);
    if (!built.ok) {
      expect(built.message.trim()).not.toBe("");
      return;
    }
    const b = built.body;
    expect(b.siteId).toBe(siteId.trim());
    expect(b.siteId).not.toBe("");
    expect(b.carrier.length).toBeLessThanOrEqual(100);
    expect(b.tractorPlate).toBe(b.tractorPlate.toUpperCase());
    expect(b.tractorPlate.length).toBeLessThanOrEqual(32);
    if (b.carrierScac !== undefined) expect(b.carrierScac).toMatch(/^[A-Z]{2,4}$/);
    if (!bringsTrailers(b.purpose)) expect(b.trailers).toBeUndefined();
    else {
      expect(b.trailers?.length ?? 0).toBeGreaterThan(0);
      if (b.appointmentId !== undefined) expect(b.trailers).toHaveLength(1);
      const units = (b.trailers ?? []).map((t) => t.unitNumber.toLowerCase());
      expect(new Set(units).size).toBe(units.length);
    }
  });
});

describe("buildReject (properties)", () => {
  test.prop([fc.string({ maxLength: 10 }), fc.record({ carrier: fc.string({ maxLength: 30 }), carrierScac: fc.string({ maxLength: 6 }), tractorPlate: fc.string({ maxLength: 20 }), appointmentId: fc.string({ maxLength: 20 }), reason: fc.oneof(fc.constant("" as const), fc.constantFrom(...REJECTION_REASONS)) })], fcParams())(
    "never throws; accepted only with a known reason and the same trimmed fields",
    (siteId, draft) => {
      const built = buildReject(siteId, draft);
      if (built.ok) {
        expect(REJECTION_REASONS).toContain(built.body.reason);
        expect(built.body.tractorPlate).toBe(draft.tractorPlate.trim().toUpperCase());
      } else expect(built.message.trim()).not.toBe("");
      if (draft.reason === "") expect(built.ok).toBe(false);
    },
  );
});
