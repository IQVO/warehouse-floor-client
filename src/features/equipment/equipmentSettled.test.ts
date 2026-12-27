import { describe, expect, it } from "vitest";
import type { Outcome } from "../../lib/commands";
import type { OutboxEntry } from "../../lib/outbox";
import { describeSettled } from "../../app/settledFallback";
import { EB } from "../../test/equipmentFixtures";
import { describeEquipmentSettled } from "./equipmentSettled";

const entry = (kind: string, meta: Record<string, string> = { unitCode: "RT-01", sessionId: "s-1" }): OutboxEntry => ({
  key: "k", kind, method: "POST", path: `${EB}/equipment-sessions/s-1/sign-offs`, meta, createdAt: 1, attempts: 1,
});
const done: Outcome = { state: "done", status: 200, data: {}, serverTime: undefined };
const problem = (slug: string, status = 409): Outcome => ({ state: "problem", status, problem: { type: `https://errors.equipment-management.warehouse-systems.dev/${slug}`, title: "T", status } });

describe("describeEquipmentSettled", () => {
  it("says a saved sign-off was sent, and a saved defect report", () => {
    expect(describeEquipmentSettled(entry("equipment-sign-off"), done)).toMatchObject({ tone: "success", what: "Your saved sign-off from RT-01 was sent. You are signed off." });
    expect(describeEquipmentSettled(entry("equipment-defect"), done)?.what).toMatch(/saved defect report for RT-01 was sent.*out of service/);
    expect(describeEquipmentSettled(entry("equipment-sign-off", {}), done)?.what).toBe("Your saved sign-off was sent. You are signed off.");
    expect(describeEquipmentSettled(entry("equipment-defect", {}), done)?.what).toMatch(/^Your saved defect report was sent/);
  });

  it("leads a refusal with what it is about, in the producer's words; a sign-off nobody knows is a calm nothing-to-end", () => {
    expect(describeEquipmentSettled(entry("equipment-defect"), problem("illegal-transition"))?.what).toMatch(/^Saved defect report \(RT-01\): That cannot be done/);
    expect(describeEquipmentSettled(entry("equipment-sign-off", {}), problem("licence-expired"))?.what).toMatch(/^Saved sign-off: Your licence/);
    expect(describeEquipmentSettled(entry("equipment-sign-off"), problem("not-found", 404))).toMatchObject({ tone: "info", what: expect.stringMatching(/nothing to end/) });
    expect(describeEquipmentSettled(entry("equipment-defect"), problem("not-found", 404))?.what).toMatch(/^Saved defect report \(RT-01\): The system does not know/);
  });

  it("says nothing for an answer it has nothing to add to, and the fallback routes equipment paths here", () => {
    expect(describeEquipmentSettled(entry("equipment-sign-off"), { state: "queued", key: "k", reason: "offline" })).toBeNull();
    expect(describeEquipmentSettled(entry("something-else"), done)).toBeNull();
    expect(describeEquipmentSettled(entry("something-else"), problem("unit-in-use"))?.what).toMatch(/^Saved equipment action \(RT-01\): Another operator/);
    expect(describeSettled(entry("equipment-sign-off"), done)).toEqual(describeEquipmentSettled(entry("equipment-sign-off"), done));
  });

  it("the success notices carry their tone and what to do next", () => {
    expect(describeEquipmentSettled(entry("equipment-sign-off"), done)).toEqual({
      tone: "success",
      what: "Your saved sign-off from RT-01 was sent. You are signed off.",
      todo: "Sign on to a unit when you need one.",
    });
    expect(describeEquipmentSettled(entry("equipment-defect"), done)).toEqual({
      tone: "warning",
      what: "Your saved defect report for RT-01 was sent. The unit is out of service and you are signed off it.",
      todo: "Choose another unit if you need one.",
    });
  });
});
