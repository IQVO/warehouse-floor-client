import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { CommandRunner } from "../lib/commands";
import { Connectivity } from "../lib/connectivity";
import { Outbox } from "../lib/outbox";
import { MemoryStore } from "../lib/storage";
import { fulfillmentApi, FULFILLMENT_BASE } from "./fulfillmentExecution";
import { inboundReceivingApi, RECEIVING_BASE, receivingReads } from "./inboundReceiving";
import { YARD_BASE, yardManagementApi, yardReads } from "./yardManagement";
import { fcParams } from "../test/fastCheck";

interface Sent {
  url: string;
  method: string;
  headers: Headers;
  body: string | undefined;
}

function device(online = true) {
  const sent: Sent[] = [];
  const fetchFn = (async (input: string, init: RequestInit) => {
    sent.push({ url: input, method: String(init.method), headers: new Headers(init.headers), body: typeof init.body === "string" ? init.body : undefined });
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
  const outbox = new Outbox(new MemoryStore());
  let n = 0;
  const runner = new CommandRunner({ outbox, connectivity: new Connectivity(online), fetchFn: () => fetchFn, newKey: () => `key-${++n}` });
  return { sent, outbox, runner, fetchFn, fulfillment: fulfillmentApi(runner), receiving: inboundReceivingApi(runner), yard: yardManagementApi(runner) };
}
type Device = ReturnType<typeof device>;

/** Each command builder with the id arguments that land in its path, and the path with `<id>` where each one goes. */
const BUILDERS: { name: string; template: string; ids: number; run: (d: Device, ids: string[]) => Promise<unknown> }[] = [
  { name: "checkIn", template: `${FULFILLMENT_BASE}/stations/<id>/check-ins`, ids: 1, run: (d, [a]) => d.fulfillment.checkIn(a as string, "occ") },
  { name: "checkOut", template: `${FULFILLMENT_BASE}/stations/<id>/check-outs`, ids: 1, run: (d, [a]) => d.fulfillment.checkOut(a as string) },
  { name: "claimNext", template: `${FULFILLMENT_BASE}/stations/<id>/task-claims`, ids: 1, run: (d, [a]) => d.fulfillment.claimNext(a as string, "PICK") },
  { name: "renewLease", template: `${FULFILLMENT_BASE}/tasks/<id>/lease-renewals`, ids: 1, run: (d, [a]) => d.fulfillment.renewLease(a as string, "s") },
  { name: "confirmPickScan", template: `${FULFILLMENT_BASE}/tasks/<id>/scans`, ids: 1, run: (d, [a]) => d.fulfillment.confirmPickScan(a as string, "s", "00012345678905", "scan-1") },
  { name: "breakCase", template: `${FULFILLMENT_BASE}/tasks/<id>/case-breaks`, ids: 1, run: (d, [a]) => d.fulfillment.breakCase(a as string, "s") },
  { name: "completeTask", template: `${FULFILLMENT_BASE}/tasks/<id>/completions`, ids: 1, run: (d, [a]) => d.fulfillment.completeTask(a as string, "s") },
  { name: "receiveScan", template: `${RECEIVING_BASE}/receipts/<id>/scans`, ids: 1, run: (d, [a]) => d.receiving.receiveScan(a as string, "scan-1", { kind: "SSCC", id: "x" }) },
  { name: "closeReceipt", template: `${RECEIVING_BASE}/receipts/<id>/closures`, ids: 1, run: (d, [a]) => d.receiving.closeReceipt(a as string) },
  { name: "checkOutVisit", template: `${YARD_BASE}/visits/<id>/check-outs`, ids: 1, run: (d, [a]) => d.yard.checkOutVisit(a as string, []) },
  { name: "completeMove", template: `${YARD_BASE}/moves/<id>/completions`, ids: 1, run: (d, [a]) => d.yard.completeMove(a as string, {} as never) },
  { name: "startDoorWork", template: `${YARD_BASE}/trailers/<id>/door-work-starts`, ids: 1, run: (d, [a]) => d.yard.startDoorWork(a as string) },
  { name: "completeDoorWork", template: `${YARD_BASE}/trailers/<id>/door-work-completions`, ids: 1, run: (d, [a]) => d.yard.completeDoorWork(a as string) },
];

const anyId = fc.string({ unit: "binary", minLength: 1, maxLength: 24 });
const hostile = fc.constantFrom("a/b", "../x", "x?y=1", "x#frag", "a b", "%2e%2e", "a%2Fb", "é", "\u0000", "x\r\nHost: evil", "..");

describe("command builders (properties)", () => {
  test.prop([fc.constantFrom(...BUILDERS), fc.oneof(anyId, hostile)], fcParams())(
    "an id never escapes its path segment: the request goes to the template with exactly that one segment, and decodes back to the id",
    async (b, id) => {
      const d = device();
      await b.run(d, [id]);
      expect(d.sent).toHaveLength(1);
      const url = d.sent[0]?.url as string;
      const [head, tail] = b.template.split("<id>") as [string, string];
      expect(url.startsWith(head)).toBe(true);
      expect(url.endsWith(tail)).toBe(true);
      const segment = url.slice(head.length, url.length - tail.length);
      expect(segment).not.toMatch(/[/?#\s]/);
      expect(decodeURIComponent(segment)).toBe(id);
      expect(url.split("/").length).toBe(b.template.split("/").length);
    },
  );

  test.prop([fc.constantFrom(...BUILDERS), anyId], fcParams())("every command is a POST through /api/ and carries a non-empty Idempotency-Key; a body (if any) says it is JSON", async (b, id) => {
    const d = device();
    await b.run(d, [id]);
    const req = d.sent[0] as Sent;
    expect(req.method).toBe("POST");
    expect(req.url.startsWith("/api/")).toBe(true);
    expect(req.headers.get("idempotency-key")).toMatch(/^key-\d+$/);
    if (req.body !== undefined) expect(req.headers.get("content-type")).toBe("application/json");
  });

  test.prop([fc.constantFrom(...BUILDERS.filter((b) => b.name !== "renewLease")), anyId, anyId], fcParams())(
    "the same action tapped twice offline is one saved command with one key; another id is another command (a lease renewal is never saved: it is sent or dropped)",
    async (b, id, other) => {
      fc.pre(id !== other);
      const d = device(false);
      await b.run(d, [id]);
      await b.run(d, [id]);
      expect(d.outbox.list()).toHaveLength(1);
      await b.run(d, [other]);
      expect(d.outbox.list()).toHaveLength(2);
      expect(new Set(d.outbox.list().map((e) => e.key)).size).toBe(2);
      expect(d.sent).toHaveLength(0);
    },
  );

  const realId = fc.stringMatching(/^[A-Za-z0-9_-]{1,12}$/);
  test.prop([realId, fc.uniqueArray(realId, { minLength: 2, maxLength: 5 })], fcParams())("pick scans of one task: each physical scan id is its own saved command (two scans of the same case count twice)", async (taskId, scanIds) => {
    const d = device(false);
    for (const scanId of scanIds) await d.fulfillment.confirmPickScan(taskId, "s", "00012345678905", scanId);
    expect(d.outbox.list()).toHaveLength(scanIds.length);
    // The same scan id again (a re-tap, a reload) is the same command.
    await d.fulfillment.confirmPickScan(taskId, "s", "00012345678905", scanIds[0] as string);
    expect(d.outbox.list()).toHaveLength(scanIds.length);
  });
});

describe("read builders (properties)", () => {
  test.prop([fc.oneof(anyId, hostile), anyId], fcParams())("GET paths keep every id inside its own segment", async (id, other) => {
    const urls: string[] = [];
    const fetchFn = (async (input: string) => {
      urls.push(input);
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    await receivingReads.getReceipt(id, fetchFn);
    await receivingReads.getCartonLabel(id, other, fetchFn);
    await yardReads.getVisit(id, fetchFn);
    await yardReads.getTrailer(id, fetchFn);
    const segments = urls.map((u) => u.split("?")[0]?.split("/").slice(3) ?? []);
    expect(segments.map((s) => s.length)).toEqual([2, 5, 2, 2]);
    expect(decodeURIComponent(segments[0]?.[1] as string)).toBe(id);
    expect(decodeURIComponent(segments[1]?.[1] as string)).toBe(id);
    expect(decodeURIComponent(segments[1]?.[3] as string)).toBe(other === "" ? "" : other);
    expect(urls.some((u) => /[?#]/.test(u))).toBe(false);
  });
});

describe("fire-and-forget commands (properties)", () => {
  test.prop([fc.string({ minLength: 1, maxLength: 12 }), fc.boolean()], fcParams())("a lease renewal is sent or dropped, never saved: offline it is `unsent` and the outbox stays empty", async (taskId, online) => {
    const d = device(online);
    const result = await d.fulfillment.renewLease(taskId, "s");
    expect(d.outbox.list()).toEqual([]);
    expect(result.state).toBe(online ? "done" : "unsent");
    expect(d.sent).toHaveLength(online ? 1 : 0);
  });
});
