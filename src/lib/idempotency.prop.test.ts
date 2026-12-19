import { afterEach, describe, expect, vi } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { newIdempotencyKey } from "./idempotency";
import { fcParams } from "../test/fastCheck";

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("newIdempotencyKey (properties)", () => {
  test.prop([fc.uint8Array({ minLength: 16, maxLength: 16 })], fcParams())("on a plain-http RF gun (no randomUUID), any 16 random bytes make a well-formed RFC 4122 v4 key", (bytes) => {
    vi.stubGlobal("crypto", {
      getRandomValues: (target: Uint8Array) => {
        target.set(bytes);
        return target;
      },
    });
    const key = newIdempotencyKey();
    expect(key).toMatch(UUID_V4);
    // Everything but the version and variant bits is the random data, so two different byte strings give two keys.
    // Only the version nibble and the two variant bits are fixed; every other bit of the random bytes is kept.
    const asHex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    const got = key.replace(/-/g, "");
    expect(got[12]).toBe("4");
    expect(got[16]).toBe((8 + (((bytes[8] as number) >> 4) & 3)).toString(16));
    for (let i = 0; i < 32; i++) if (i !== 12 && i !== 16) expect(got[i]).toBe(asHex[i]);
  });

  test.prop([fc.array(fc.uint8Array({ minLength: 16, maxLength: 16 }), { minLength: 2, maxLength: 20 })], fcParams())("keys differ whenever the random bytes differ in the bits that are not fixed", (all) => {
    let i = 0;
    vi.stubGlobal("crypto", {
      getRandomValues: (target: Uint8Array) => {
        target.set(all[i++ % all.length] as Uint8Array);
        return target;
      },
    });
    const keys = all.map(() => newIdempotencyKey());
    for (const k of keys) expect(k).toMatch(UUID_V4);
    const significant = (b: Uint8Array) => Array.from(b, (x, n) => (n === 6 ? x & 0x0f : n === 8 ? x & 0x3f : x)).join(",");
    expect(new Set(keys).size).toBe(new Set(all.map(significant)).size);
  });

  test.prop([fc.integer({ min: 2, max: 200 })], fcParams())("the platform path never repeats a key", (n) => {
    vi.unstubAllGlobals();
    const keys = new Set(Array.from({ length: n }, () => newIdempotencyKey()));
    expect(keys.size).toBe(n);
    for (const k of keys) expect(k).toMatch(UUID_V4);
  });
});
