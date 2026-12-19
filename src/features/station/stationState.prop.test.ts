import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { DEFAULT_LEASE_MS, MAX_LEASE_MS, MIN_LEASE_MS, leaseDurationFromClaim, loadPersisted, type Persisted } from "./stationState";
import { parseCapabilities } from "./parseCapabilities";
import type { Task } from "../../api/fulfillmentExecution";
import { fcParams } from "../../test/fastCheck";

const task = (leaseExpiry: Task["leaseExpiry"]): Task => ({ id: "t-1", type: "PICK", status: "CLAIMED", leaseExpiry });
const NOW = 1_800_000_000_000;

describe("leaseDurationFromClaim (properties)", () => {
  test.prop([fc.option(fc.oneof(fc.string({ maxLength: 30 }), fc.date({ noInvalidDate: true }).map((d) => d.toISOString())), { nil: undefined }), fc.option(fc.integer({ min: 0, max: 4e12 }), { nil: undefined }), fc.integer({ min: 0, max: 4e12 })], fcParams())(
    "always yields a usable lease length between the minimum and the maximum, whatever the service sent",
    (expiry, serverTime, localNow) => {
      const ms = leaseDurationFromClaim(task(expiry), serverTime, localNow);
      expect(ms).toBeGreaterThanOrEqual(MIN_LEASE_MS);
      expect(ms).toBeLessThanOrEqual(MAX_LEASE_MS);
      expect(Number.isFinite(ms)).toBe(true);
    },
  );

  test.prop([fc.integer({ min: MIN_LEASE_MS / 1000, max: MAX_LEASE_MS / 1000 }), fc.integer({ min: -3_000_000, max: 3_000_000 })], fcParams())(
    "the length is the service's own expiry minus the service's own clock, immune to the device clock being wrong",
    (seconds, skew) => {
      const serverNow = NOW;
      const expiry = new Date(serverNow + seconds * 1000).toISOString();
      const deviceNow = NOW + skew * 1000;
      expect(leaseDurationFromClaim(task(expiry), serverNow, deviceNow)).toBe(seconds * 1000);
    },
  );

  test.prop([fc.integer({ min: 1, max: 9 }), fc.integer({ min: 3601, max: 100_000 })], fcParams())("an absurd lease (under the minimum or past the maximum) falls back to the default", (tooShort, tooLong) => {
    expect(leaseDurationFromClaim(task(new Date(NOW + tooShort * 1000).toISOString()), NOW, NOW)).toBe(DEFAULT_LEASE_MS);
    expect(leaseDurationFromClaim(task(new Date(NOW + tooLong * 1000).toISOString()), NOW, NOW)).toBe(DEFAULT_LEASE_MS);
    expect(leaseDurationFromClaim(task(null), NOW, NOW)).toBe(DEFAULT_LEASE_MS);
  });
});

describe("loadPersisted (properties)", () => {
  const station = fc.record({ id: fc.string({ minLength: 1, maxLength: 8 }), capabilities: fc.array(fc.string({ maxLength: 5 }), { maxLength: 3 }), fromBin: fc.string({ maxLength: 4 }), toBin: fc.string({ maxLength: 4 }), quantity: fc.nat(100), priority: fc.constantFrom("NORMAL" as const, "URGENT" as const) });
  const held = fc.record({ task: fc.record({ id: fc.string({ minLength: 1, maxLength: 8 }), type: fc.constant("PICK"), status: fc.constant("CLAIMED" as const) }), leaseDurationMs: fc.nat(), leaseExpiresAt: fc.nat() });
  const persisted = fc.record({ station: fc.option(station, { nil: null }), occupantId: fc.option(fc.string({ maxLength: 8 }), { nil: null }), held: fc.option(held, { nil: null }) });

  test.prop([fc.oneof(fc.string({ unit: "binary", maxLength: 100 }), fc.jsonValue().map((j) => JSON.stringify(j)), fc.constant(null))], fcParams())(
    "any stored text loads without throwing into a coherent state",
    (raw) => {
      const p = loadPersisted(raw);
      expect(p.station === null || typeof p.station.id === "string").toBe(true);
      expect(p.occupantId === null || typeof p.occupantId === "string").toBe(true);
      // A held task without a station is meaningless: it is never restored.
      if (p.station === null) expect(p.held).toBeNull();
      if (p.held !== null) expect(typeof p.held.leaseExpiresAt).toBe("number");
    },
  );

  // A stored state written by another build (or edited by hand) with ONE field of the wrong type: the part that
  // holds it is dropped whole, the rest is kept. Random JSON almost never produces these near misses.
  const BAD = fc.oneof(fc.constant(null), fc.boolean(), fc.constant([]), fc.constant({})); // never a string or a number
  const FIELDS = ["station", "station.id", "held", "held.task", "held.task.id", "held.leaseExpiresAt", "held.leaseDurationMs", "occupantId"] as const;
  test.prop([station, held, fc.string({ maxLength: 8 }), fc.constantFrom(...FIELDS), BAD], fcParams())(
    "one field of the wrong type drops exactly the part that holds it (station, held task or occupant)",
    (st, hd, occupant, field, bad) => {
      const raw = JSON.parse(JSON.stringify({ station: st, occupantId: occupant, held: hd })) as Record<string, Record<string, unknown>>;
      const [top, ...rest] = field.split(".") as [string, ...string[]];
      if (rest.length === 0) (raw as Record<string, unknown>)[top] = bad;
      else {
        let at = raw[top] as Record<string, unknown>;
        for (const k of rest.slice(0, -1)) at = at[k] as Record<string, unknown>;
        at[rest.at(-1) as string] = bad;
      }
      const back = loadPersisted(JSON.stringify(raw));
      const stationBroken = top === "station";
      expect(back.station).toEqual(stationBroken ? null : st);
      expect(back.occupantId).toBe(top === "occupantId" ? null : occupant);
      expect(back.held).toEqual(stationBroken || top === "held" ? null : hd);
    },
  );

  test.prop([persisted], fcParams())("what was saved is what comes back (a held task only together with its station)", (state) => {
    const back = loadPersisted(JSON.stringify(state));
    const expected: Persisted = { station: state.station as Persisted["station"], occupantId: state.occupantId, held: state.station === null ? null : (state.held as Persisted["held"]) };
    expect(back).toEqual(expected);
  });
});

describe("parseCapabilities (properties)", () => {
  const word = fc.stringMatching(/^[A-Za-z0-9_-]{1,8}$/);
  const separator = fc.stringMatching(/^[ ,;\t\n]{1,3}$/);

  test.prop([fc.array(word, { maxLength: 8 }), separator, separator, separator], fcParams())("round trip: any separator style gives back the words, without repeats, in first-seen order", (words, s1, s2, s3) => {
    const text = `${s1}${words.join(s2)}${s3}`;
    expect(parseCapabilities(text)).toEqual([...new Set(words)]);
  });

  test.prop([fc.string({ unit: "binary", maxLength: 80 })], fcParams())("never yields an empty entry, a duplicate, or a token holding a separator; and is idempotent through a join", (text) => {
    const caps = parseCapabilities(text);
    expect(new Set(caps).size).toBe(caps.length);
    for (const c of caps) {
      expect(c).not.toBe("");
      expect(c).not.toMatch(/[\s,;]/);
    }
    expect(parseCapabilities(caps.join(", "))).toEqual(caps);
  });
});
