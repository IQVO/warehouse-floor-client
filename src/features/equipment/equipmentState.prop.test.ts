import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { fcParams } from "../../test/fastCheck";
import { loadEquipment, unitLabel, type ActiveSession } from "./equipmentState";

const word = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._-]{0,15}$/);
const session = fc.record(
  { sessionId: word, site: word, unitCode: word, typeCode: word, stationId: word, associateId: word, signedOnAt: fc.integer({ min: 0, max: 2_000_000_000_000 }) },
  { requiredKeys: ["sessionId", "site", "unitCode", "typeCode", "stationId", "associateId", "signedOnAt"] },
);
const named = fc.tuple(session, fc.option(word, { nil: undefined })).map(([s, typeName]): ActiveSession => (typeName === undefined ? s : { ...s, typeName }));

describe("loadEquipment (properties)", () => {
  test.prop([fc.string({ unit: "binary", maxLength: 300 })], fcParams())("never throws, and anything it returns is a whole session or none", (raw) => {
    const loaded = loadEquipment(raw);
    if (loaded.session !== null) for (const k of ["sessionId", "site", "unitCode", "typeCode", "stationId", "associateId"] as const) expect(loaded.session[k]).not.toBe("");
    if (loaded.site !== null) expect(loaded.site).not.toBe("");
  });

  test.prop([fc.option(word, { nil: null }), fc.option(named, { nil: null })], fcParams())("what was saved is what is read back (a round trip)", (site, held) => {
    expect(loadEquipment(JSON.stringify({ site, session: held }))).toEqual({ site, session: held });
  });

  test.prop([named, fc.constantFrom("sessionId", "site", "unitCode", "typeCode", "stationId", "associateId", "signedOnAt")], fcParams())("a session with one required member damaged is dropped, never half-read", (held, field) => {
    const damaged = { ...held, [field]: undefined };
    expect(loadEquipment(JSON.stringify({ site: null, session: damaged })).session).toBeNull();
  });

  test.prop([word, fc.option(word, { nil: undefined })], fcParams())("a unit is labelled by its code, with the type's name when it is known", (unitCode, typeName) => {
    const label = unitLabel({ unitCode, ...(typeName === undefined ? {} : { typeName }) });
    expect(label.startsWith(unitCode)).toBe(true);
    expect(label.includes("(")).toBe(typeName !== undefined);
  });
});
