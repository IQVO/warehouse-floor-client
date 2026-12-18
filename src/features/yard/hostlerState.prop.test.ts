import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { HOSTLER_KEY, leaseDeadline, loadHeld, saveHeld, type HeldMove } from "./hostlerState";
import { turnAwayTitle, withTurnAway, type TurnAway } from "./turnAway";
import { MemoryStore } from "../../lib/storage";
import type { Message } from "../../api/problemMessages";
import type { Move } from "../../api/yardManagement";
import { fcParams } from "../../test/fastCheck";

const NOW = 1_800_000_000_000;

describe("hostler held move (properties)", () => {
  const held: fc.Arbitrary<HeldMove> = fc
    .record({
      moveId: fc.string({ minLength: 1, maxLength: 12 }),
      code: fc.string({ maxLength: 12 }),
      unit: fc.option(fc.string({ maxLength: 8 }), { nil: undefined }),
      leaseDeadline: fc.option(fc.integer({ min: 0, max: 4e12 }), { nil: null }),
    })
    .map((r) => ({ move: { moveId: r.moveId, to: { kind: "DOOR", code: r.code } } as unknown as Move, ...(r.unit === undefined ? {} : { unit: r.unit }), leaseDeadline: r.leaseDeadline }));

  test.prop([held], fcParams())("save then load gives the same held move back; saving null clears it", (h) => {
    const store = new MemoryStore();
    saveHeld(store, h);
    expect(loadHeld(store)).toEqual(h);
    saveHeld(store, null);
    expect(loadHeld(store)).toBeNull();
    expect(store.getItem(HOSTLER_KEY)).toBeNull();
  });

  test.prop([fc.oneof(fc.string({ unit: "binary", maxLength: 80 }), fc.jsonValue().map((j) => JSON.stringify(j)))], fcParams())("loadHeld on any stored text never throws; it is null or a move with an id and a destination", (raw) => {
    const store = new MemoryStore();
    store.setItem(HOSTLER_KEY, raw);
    const h = loadHeld(store);
    if (h !== null) {
      expect(typeof h.move.moveId).toBe("string");
      expect(typeof h.move.to.code).toBe("string");
      expect(h.leaseDeadline === null || typeof h.leaseDeadline === "number").toBe(true);
    }
  });
});

describe("leaseDeadline (properties)", () => {
  const iso = (ms: number) => new Date(ms).toISOString();
  const offset = fc.integer({ min: -3_600_000, max: 3_600_000 });

  test.prop([offset, offset], fcParams())("the countdown does not depend on how wrong the device clock is (service expiry minus service clock, on the local clock)", (remainingMs, skew) => {
    const serverNow = NOW;
    const localNow = NOW + skew;
    expect(leaseDeadline(iso(serverNow + remainingMs), serverNow, localNow)).toBe(localNow + remainingMs);
  });

  test.prop([fc.integer({ min: 0, max: 4e12 }), fc.integer({ min: 0, max: 4e12 }), fc.integer({ min: 0, max: 4e12 })], fcParams())("later expiry, later deadline (monotone); no response date means the local clock stands in", (a, b, localNow) => {
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    const dl = leaseDeadline(iso(lo), localNow, localNow) as number;
    const dh = leaseDeadline(iso(hi), localNow, localNow) as number;
    expect(dl).toBeLessThanOrEqual(dh);
    expect(leaseDeadline(iso(lo), undefined, localNow)).toBe(lo);
  });

  test.prop([fc.oneof(fc.constant(null), fc.constant(undefined), fc.string({ maxLength: 12 }).filter((s) => Number.isNaN(Date.parse(s)))), fc.option(fc.integer(), { nil: undefined }), fc.integer()], fcParams())(
    "no usable expiry is null, never a made-up deadline",
    (expiry, serverTime, localNow) => {
      expect(leaseDeadline(expiry, serverTime, localNow)).toBeNull();
    },
  );
});

describe("withTurnAway (model-based)", () => {
  const message: Message = { tone: "warning", what: "w", todo: "t" };
  const event = fc.record({ plate: fc.constantFrom("", "AB1", "CD2", "EF3"), inForm: fc.boolean(), what: fc.constantFrom("m1", "m2") });

  test.prop([fc.array(event, { maxLength: 20 })], fcParams())("no plate is named twice, a blank plate adds none, the last message wins and `blocking` once true stays true", (events) => {
    let state: TurnAway | null = null;
    const plates: string[] = [];
    let blocking = false;
    for (const e of events) {
      state = withTurnAway(state, e.plate, { ...message, what: e.what }, e.inForm);
      // reference model: remove an earlier mention, append the new one (unless blank)
      const at = plates.indexOf(e.plate);
      if (at >= 0) plates.splice(at, 1);
      if (e.plate !== "") plates.push(e.plate);
      blocking = blocking || e.inForm;
      expect(state.tractorPlates).toEqual(plates);
      expect(state.blocking).toBe(blocking);
      expect(state.message.what).toBe(e.what);
      expect(new Set(state.tractorPlates).size).toBe(state.tractorPlates.length);
    }
  });

  test.prop([fc.array(fc.stringMatching(/^[A-Z0-9]{1,7}$/), { maxLength: 6 })], fcParams())("the title names every plate and never says 'undefined'", (plates) => {
    const title = turnAwayTitle(plates);
    for (const p of plates) expect(title).toContain(p);
    expect(title).not.toMatch(/undefined/);
  });
});
