import { describe, expect, it } from "vitest";
import { loadEquipment, unitLabel } from "./equipmentState";

const session = { sessionId: "s-1", site: "WH1", unitCode: "RT-01", typeCode: "reach-truck", typeName: "Reach truck", stationId: "station-1", associateId: "worker-42", signedOnAt: 1_700_000_000_000 };

describe("loadEquipment", () => {
  it("reads what was saved", () => {
    expect(loadEquipment(JSON.stringify({ site: "WH2", session }))).toEqual({ site: "WH2", session });
  });

  it("keeps a session whose type name is unknown", () => {
    const { typeName: _name, ...bare } = session;
    expect(loadEquipment(JSON.stringify({ site: null, session: bare })).session).toEqual(bare);
  });

  it.each([
    ["nothing saved", null],
    ["not JSON", "{nope"],
    ["JSON that is not an object", "[1]"],
    ["null", "null"],
  ])("%s is the empty state", (_name, raw) => {
    expect(loadEquipment(raw)).toEqual({ site: null, session: null });
  });

  it.each(["sessionId", "site", "unitCode", "typeCode", "stationId", "associateId", "signedOnAt"])("a session without %s is dropped, the site kept", (field) => {
    const broken = { ...session, [field]: field === "signedOnAt" ? "soon" : "" };
    expect(loadEquipment(JSON.stringify({ site: "WH2", session: broken }))).toEqual({ site: "WH2", session: null });
  });

  it("a site that is not text is ignored", () => {
    expect(loadEquipment(JSON.stringify({ site: 7, session: null }))).toEqual({ site: null, session: null });
  });
});

describe("unitLabel", () => {
  it("names the unit and, when known, its type", () => {
    expect(unitLabel({ unitCode: "RT-01", typeName: "Reach truck" })).toBe("RT-01 (Reach truck)");
    expect(unitLabel({ unitCode: "RT-01" })).toBe("RT-01");
  });
});
