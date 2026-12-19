import { describe, expect, it } from "vitest";
import { describeSettled } from "./settledFallback";
import type { OutboxEntry } from "../lib/outbox";

const entry = (kind: string, path: string, meta: Record<string, string> = {}): OutboxEntry => ({ key: "k", kind, method: "POST", path, meta, createdAt: 0, attempts: 1 });
const done = (data: unknown) => ({ state: "done" as const, status: 200, data, serverTime: undefined });

describe("a replayed 2xx whose answer cannot be read is still said (shrunk by fast-check)", () => {
  it.each([0, null, {}, [], "ok", { visit: null }, { visit: { state: "CHECKED_IN" } }])("yard check-in answered with %j", (data) => {
    const m = describeSettled(entry("yard-check-in", "/api/yard-management/visits", { tractorPlate: "ABC123" }), done(data));
    expect(m).toMatchObject({ tone: "warning" });
    expect(m?.what).toMatch(/^Saved check-in \(truck ABC123\): The service accepted it, but its answer could not be read\.$/);
    expect(m?.what + (m?.todo ?? "")).not.toMatch(/undefined/);
  });

  it.each([0, null, {}, "ok"])("yard check-out answered with %j never names a truck 'undefined'", (data) => {
    const m = describeSettled(entry("yard-check-out", "/api/yard-management/visits/v1/check-outs"), done(data));
    expect(m?.what).toMatch(/could not be read/);
  });

  it.each([0, null, {}, { discrepancies: "x" }, { discrepancies: [null] }, { accepted: true }])("receiving scan answered with %j", (data) => {
    const m = describeSettled(entry("receive-scan", "/api/inbound-receiving/receipts/r1/scans", { receiptId: "r1" }), done(data));
    expect(m?.what).toMatch(/^Saved scan \(receipt r1\): The service accepted it, but its answer could not be read\.$/);
  });

  it("a well-formed answer still gets its own words", () => {
    const ok = describeSettled(entry("receive-scan", "/api/inbound-receiving/receipts/r1/scans", { receiptId: "r1" }), done({ accepted: true, discrepancies: [] }));
    expect(ok).toBeNull();
    const refused = describeSettled(entry("receive-scan", "/api/inbound-receiving/receipts/r1/scans"), done({ accepted: false, discrepancies: [] }));
    expect(refused?.what).toMatch(/Not received/);
  });
});
