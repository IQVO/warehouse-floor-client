import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { addSettledNotice, describeSettled, type SettledNotice } from "./settledFallback";
import type { Message } from "../api/problemMessages";
import type { Outcome } from "../lib/commands";
import type { OutboxEntry } from "../lib/outbox";
import { fcParams } from "../test/fastCheck";

const message: fc.Arbitrary<Message> = fc.record({
  tone: fc.constantFrom("info" as const, "success" as const, "warning" as const, "danger" as const),
  what: fc.constantFrom("A", "B", "C", "D"),
  todo: fc.constantFrom("x", "y"),
});

describe("addSettledNotice (model-based)", () => {
  test.prop([fc.array(message, { maxLength: 40 })], fcParams())("keeps every different message once, counts the repeats, never drops one", (messages) => {
    let list: readonly SettledNotice[] = [];
    // Model: first-seen order of (what, todo), with a counter.
    const model = new Map<string, { message: Message; times: number }>();
    for (const m of messages) {
      list = addSettledNotice(list, m);
      const k = `${m.what}|${m.todo}`;
      const seen = model.get(k);
      if (seen === undefined) model.set(k, { message: m, times: 1 });
      else seen.times += 1;
      // after every step
      expect(list.map((n) => [n.what, n.todo, n.times])).toEqual([...model.values()].map((v) => [v.message.what, v.message.todo, v.times]));
    }
    expect(list.reduce((sum, n) => sum + n.times, 0)).toBe(messages.length);
    const ids = list.map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual([...ids].sort((a, b) => a - b));
  });

  test.prop([fc.array(message, { maxLength: 20 }), message], fcParams())("never mutates the list it was given", (messages, extra) => {
    const list = messages.reduce<readonly SettledNotice[]>((l, m) => addSettledNotice(l, m), []);
    const snapshot = JSON.stringify(list);
    addSettledNotice(list, extra);
    expect(JSON.stringify(list)).toBe(snapshot);
  });
});

describe("describeSettled (fuzz: whatever the service answered on a replay)", () => {
  const path = fc.constantFrom("/api/yard-management/visits", "/api/inbound-receiving/receipts/r1/scans", "/api/fulfillment-execution/tasks/t/completions", "/api/other/x", "/x");
  const kind = fc.constantFrom("yard-check-in", "yard-reject", "yard-check-out", "yard-claim", "yard-complete-move", "yard-door-start", "receive-scan", "close-receipt", "complete", "constructor", "x");
  const entry: fc.Arbitrary<OutboxEntry> = fc.record({
    key: fc.constant("k"),
    kind,
    method: fc.constant("POST" as const),
    path,
    meta: fc.dictionary(fc.constantFrom("tractorPlate", "receiptId", "taskId"), fc.string({ maxLength: 8 })),
    createdAt: fc.constant(0),
    attempts: fc.constant(1),
  });
  const data = fc.oneof(fc.constant(undefined), fc.jsonValue());
  const problem = fc.record({ type: fc.oneof(fc.constant("about:blank"), fc.string({ maxLength: 20 })), title: fc.string({ maxLength: 20 }), status: fc.integer({ min: 400, max: 599 }) });
  const outcome: fc.Arbitrary<Outcome> = fc.oneof(
    data.map((d) => ({ state: "done" as const, status: 200, data: d, serverTime: undefined })),
    problem.map((p) => ({ state: "problem" as const, status: p.status, problem: p })),
    fc.constantFrom("offline" as const, "unreachable" as const, "unavailable" as const).map((reason) => ({ state: "queued" as const, key: "k", reason })),
    fc.constantFrom("offline" as const, "unreachable" as const, "unavailable" as const).map((reason) => ({ state: "unsent" as const, reason })),
  );

  test.prop([entry, outcome], fcParams())("never throws, and says either nothing or a speakable message", (e, o) => {
    const m = describeSettled(e, o);
    if (m === null) return;
    expect(typeof m.what).toBe("string");
    expect(m.what.trim()).not.toBe("");
    expect(typeof m.todo).toBe("string");
    expect(m.what + m.todo).not.toMatch(/undefined|\[object/);
  });

  test.prop([entry, problem], fcParams())("a refusal is never silent: every problem outcome has a message, led by what it was about", (e, p) => {
    const m = describeSettled(e, { state: "problem", status: p.status, problem: p });
    expect(m).not.toBeNull();
    expect(m?.what).toMatch(/^Saved /);
  });
});
