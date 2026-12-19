import { afterEach, describe, expect, it, vi } from "vitest";
import { CommandRunner, type CommandSpec } from "./commands";
import { Connectivity } from "./connectivity";
import { Outbox, type OutboxEntry } from "./outbox";
import { MemoryStore } from "./storage";

/*
 * What leaves the device and what the runner does around a request: headers, body, the connectivity signal, the
 * fire-and-forget path, the replay timer. These are the gaps the mutation run found in the runner and outbox tests
 * (see MUTATION.md); each test names the behaviour it pins.
 */

interface Sent {
  path: string;
  init: RequestInit;
}

function rig(answer: (path: string) => Response | Promise<Response> = () => new Response(null, { status: 204 }), online = true) {
  const store = new MemoryStore();
  const outbox = new Outbox(store);
  const connectivity = new Connectivity(online);
  const sent: Sent[] = [];
  let n = 0;
  const runner = new CommandRunner({
    outbox,
    connectivity,
    newKey: () => `k${++n}`,
    fetchFn: () =>
      (async (path: string, init: RequestInit) => {
        sent.push({ path, init });
        return answer(path);
      }) as unknown as typeof fetch,
  });
  return { store, outbox, connectivity, runner, sent };
}

const headers = (s: Sent | undefined) => new Headers(s?.init.headers);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the request as it leaves", () => {
  it("asks for JSON or problem+JSON, sends the body as JSON with its content type, and nothing when there is no body", async () => {
    const { runner, sent } = rig();
    await runner.submit({ kind: "a", path: "/api/a", body: { q: 1 } });
    await runner.submit({ kind: "b", path: "/api/b" });
    expect(headers(sent[0]).get("Accept")).toBe("application/json, application/problem+json");
    expect(headers(sent[0]).get("Content-Type")).toBe("application/json");
    expect(sent[0]?.init.body).toBe('{"q":1}');
    expect(sent[0]?.init.method).toBe("POST");
    expect(headers(sent[1]).get("Content-Type")).toBeNull();
    expect(sent[1]?.init.body).toBeUndefined();
  });

  it("stores an entry without a body or dedupeId exactly as built (no `body`/`dedupeId` keys)", async () => {
    const { runner, store } = rig(() => new Response("upstream", { status: 503 }));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await runner.submit({ kind: "a", path: "/api/a", method: "PUT" });
    const [entry] = JSON.parse(store.getItem("wfc.outbox.v1") ?? "[]") as Record<string, unknown>[];
    expect(entry).toBeDefined();
    expect(Object.keys(entry ?? {}).sort()).toEqual(["attempts", "createdAt", "key", "kind", "meta", "method", "path"]);
    expect(entry?.method).toBe("PUT");
  });

  it("a network failure marks the edge unreachable; any HTTP answer, even a 503, marks it reachable again", async () => {
    let down = true;
    const { runner, connectivity } = rig(() => {
      if (down) throw new TypeError("Failed to fetch");
      return new Response("upstream", { status: 503 });
    });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await runner.submit({ kind: "a", path: "/api/a", dedupeId: "a" });
    expect(connectivity.isOnline()).toBe(false);
    down = false;
    await runner.flush();
    expect(connectivity.isOnline()).toBe(true);
  });

  it("reads a 2xx answer's JSON body and Date; a body that is not JSON gives no data", async () => {
    const date = "Tue, 01 Dec 2026 10:00:00 GMT";
    const { runner } = rig((p) => (p === "/api/json" ? new Response('{"n":2}', { status: 200, headers: { Date: date } }) : new Response("not json", { status: 200 })));
    expect(await runner.submit({ kind: "a", path: "/api/json" })).toEqual({ state: "done", status: 200, data: { n: 2 }, serverTime: Date.parse(date) });
    expect(await runner.submit({ kind: "b", path: "/api/text" })).toEqual({ state: "done", status: 200, data: undefined, serverTime: undefined });
  });
});

describe("fire-and-forget commands (persist: false, lease renewal)", () => {
  const renew: CommandSpec = { kind: "renew", path: "/api/renew", body: { s: 1 }, dedupeId: "renew", persist: false };

  it("offline: unsent for the reason 'offline', nothing sent, nothing stored", async () => {
    const { runner, sent, store } = rig(undefined, false);
    expect(await runner.submit(renew)).toEqual({ state: "unsent", reason: "offline" });
    expect(sent).toHaveLength(0);
    expect(store.getItem("wfc.outbox.v1")).toBeNull();
  });

  it("answered: the answer goes to the caller only; the outbox is never written and no replay listener hears it", async () => {
    const { runner, outbox, store } = rig();
    const heard = vi.fn(() => true);
    runner.onSettled(heard);
    let writes = 0;
    outbox.subscribe(() => (writes += 1));
    expect(await runner.submit(renew)).toMatchObject({ state: "done", status: 204 });
    expect(heard).not.toHaveBeenCalled();
    expect(writes).toBe(0);
    expect(store.getItem("wfc.outbox.v1")).toBeNull();
  });
});

describe("start(): replay on reconnect and on a timer", () => {
  function queuedRig() {
    const r = rig(() => new Response("upstream", { status: 503 }));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    return r;
  }

  it("flushes at once, on every 'online' event and every interval while something is deliverable; stop() ends both", async () => {
    vi.useFakeTimers();
    const r = queuedRig();
    await r.runner.submit({ kind: "a", path: "/api/a", dedupeId: "a" });
    const flush = vi.spyOn(r.runner, "flush");
    const target = new EventTarget();
    const stop = r.runner.start(target as unknown as Window);
    expect(flush).toHaveBeenCalledTimes(1);
    target.dispatchEvent(new Event("online"));
    expect(flush).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(flush).toHaveBeenCalledTimes(3);
    stop();
    target.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(flush).toHaveBeenCalledTimes(3);
  });

  it("the timer does not flush when the outbox is empty or every entry is stuck", async () => {
    vi.useFakeTimers();
    const r = queuedRig();
    const stop = r.runner.start(new EventTarget() as unknown as Window);
    const flush = vi.spyOn(r.runner, "flush");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(flush).not.toHaveBeenCalled();
    r.outbox.put({ key: "s", kind: "a", method: "POST", path: "/api/a", meta: {}, createdAt: 0, attempts: 8, stuck: true });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(flush).not.toHaveBeenCalled();
    stop();
  });
});

describe("Outbox subscriptions and the stored-entry guard", () => {
  const valid: OutboxEntry = { key: "k1", kind: "complete", method: "POST", path: "/api/x/1", meta: { a: "b" }, createdAt: 1, attempts: 0 };

  it("an unsubscribed listener hears nothing more; refresh() after another tab's write notifies once", () => {
    const store = new MemoryStore();
    const outbox = new Outbox(store);
    const gone = vi.fn();
    const live = vi.fn();
    outbox.subscribe(gone)();
    outbox.subscribe(live);
    new Outbox(store).put(valid);
    outbox.refresh();
    expect(live).toHaveBeenCalledTimes(1);
    expect(gone).not.toHaveBeenCalled();
    expect(outbox.list()).toEqual([valid]);
  });

  // One field of a stored entry wrong (another build, a hand edit): that entry is dropped, its neighbours kept.
  const FIELDS: [string, unknown][] = [
    ["key", 7], ["key", ""], ["kind", 1], ["method", "GET"], ["path", 3], ["path", "/other/x"], ["createdAt", "1"],
    ["attempts", "0"], ["stuck", "yes"], ["meta", null], ["meta", "x"],
  ];
  it.each(FIELDS)("a stored entry whose %s is %j is dropped, and only that one", (field, bad) => {
    const store = new MemoryStore();
    store.setItem("wfc.outbox.v1", JSON.stringify([valid, { ...valid, key: "k2", [field]: bad }, { ...valid, key: "k3" }]));
    expect(new Outbox(store).list().map((e) => e.key)).toEqual(["k1", "k3"]);
  });

  it("a stored value that is not an array, or an array of non-objects, is an empty outbox", () => {
    for (const raw of ['{"0":{}}', "[null, 1, \"x\"]", "{}"]) {
      const store = new MemoryStore();
      store.setItem("wfc.outbox.v1", raw);
      expect(new Outbox(store).list()).toEqual([]);
    }
  });
});
