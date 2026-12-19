import { afterAll, describe, expect, it } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { Outbox, type OutboxEntry } from "./outbox";
import { MemoryStore, type KeyValueStore } from "./storage";
import { fcParams } from "../test/fastCheck";
import { modelCoverage } from "../test/modelCoverage";

const cov = modelCoverage();

const STORAGE_KEY = "wfc.outbox.v1";

/**
 * Entries as the runner builds them: one logical action `a` has a dedupeId `d<a>`; each body version of it gets a
 * fresh key `k<a>.<v>` (a changed body is a new key that takes the old entry's place). Entries without a dedupeId
 * (`n<v>`) are never merged with anything else.
 */
const entryArb: fc.Arbitrary<OutboxEntry> = fc
  .record({
    action: fc.integer({ min: 0, max: 2 }),
    version: fc.integer({ min: 0, max: 2 }),
    named: fc.boolean(),
    kind: fc.constantFrom("complete", "claim", "receive-scan", "yard-check-in"),
    method: fc.constantFrom("POST" as const, "PUT" as const),
    body: fc.option(fc.jsonValue(), { nil: undefined }),
    meta: fc.dictionary(fc.constantFrom("taskId", "receiptId", "plate"), fc.string({ maxLength: 8 })),
    createdAt: fc.nat(),
    attempts: fc.integer({ min: 0, max: 8 }),
    stuck: fc.option(fc.boolean(), { nil: undefined }),
  })
  .map((r) => ({
    key: r.named ? `k${r.action}.${r.version}` : `n${r.action}.${r.version}`,
    kind: r.kind,
    method: r.method,
    path: `/api/fulfillment-execution/tasks/t-${r.action}/completions`,
    ...(r.body === undefined ? {} : { body: r.body }),
    ...(r.named ? { dedupeId: `d${r.action}` } : {}),
    meta: r.meta,
    createdAt: r.createdAt,
    attempts: r.attempts,
    ...(r.stuck === undefined ? {} : { stuck: r.stuck }),
  }));

/** The same value after a JSON trip: what a fresh page load reads back from the store. */
const stored = (entries: readonly OutboxEntry[]): unknown => JSON.parse(JSON.stringify(entries));

interface Model {
  entries: OutboxEntry[];
}
interface Real {
  outbox: Outbox;
  store: MemoryStore;
  emitted: { n: number };
}
type Cmd = fc.Command<Model, Real>;

class PutCmd implements Cmd {
  readonly entry: OutboxEntry;
  constructor(entry: OutboxEntry) {
    this.entry = entry;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    r.outbox.put(this.entry);
    // Contract: replace the entry with the same key or dedupeId IN PLACE (queue position kept), else append.
    const at = m.entries.findIndex((e) => e.key === this.entry.key || (this.entry.dedupeId !== undefined && e.dedupeId === this.entry.dedupeId));
    if (at >= 0) {
      cov.note(m.entries[at]?.key === this.entry.key ? "state: same key replaced" : "state: dedupeId replaced in place");
      m.entries[at] = this.entry;
    } else m.entries.push(this.entry);
    if (m.entries.length >= 3) cov.note("state: three or more queued");
  }
  toString = () => `put(${this.entry.key}${this.entry.dedupeId === undefined ? "" : `/${this.entry.dedupeId}`}, attempts=${this.entry.attempts})`;
}

class UpdateCmd implements Cmd {
  readonly key: string;
  readonly attempts: number;
  readonly stuck: boolean | undefined;
  constructor(key: string, attempts: number, stuck: boolean | undefined) {
    this.key = key;
    this.attempts = attempts;
    this.stuck = stuck;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    const patch = this.stuck === undefined ? { attempts: this.attempts } : { attempts: this.attempts, stuck: this.stuck };
    if (!m.entries.some((e) => e.key === this.key)) cov.note("illegal: update an unknown key");
    if (this.stuck === true) cov.note("state: marked stuck");
    r.outbox.update(this.key, patch);
    m.entries = m.entries.map((e) => (e.key === this.key ? { ...e, ...patch } : e));
  }
  toString = () => `update(${this.key}, ${this.attempts}, ${String(this.stuck)})`;
}

class RetryCmd implements Cmd {
  readonly key: string;
  constructor(key: string) {
    this.key = key;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    if (!m.entries.some((e) => e.key === this.key)) cov.note("illegal: retry an unknown key");
    r.outbox.retry(this.key);
    m.entries = m.entries.map((e) => (e.key === this.key ? { ...e, attempts: 0, stuck: undefined } : e));
  }
  toString = () => `retry(${this.key})`;
}

class RemoveCmd implements Cmd {
  readonly key: string;
  constructor(key: string) {
    this.key = key;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    const had = m.entries.some((e) => e.key === this.key);
    if (!had) cov.note("illegal: remove an unknown key");
    const before = r.emitted.n;
    r.outbox.remove(this.key);
    m.entries = m.entries.filter((e) => e.key !== this.key);
    // Removing a key that is not queued is silent: no write, no notification.
    expect(r.emitted.n).toBe(before + (had ? 1 : 0));
  }
  toString = () => `remove(${this.key})`;
}

/** Another tab writes to the same store, then this one re-reads it. */
class OtherTabCmd implements Cmd {
  readonly entry: OutboxEntry;
  readonly remove: boolean;
  constructor(entry: OutboxEntry, remove: boolean) {
    this.entry = entry;
    this.remove = remove;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    const other = new Outbox(r.store);
    if (this.remove) {
      other.remove(this.entry.key);
      m.entries = m.entries.filter((e) => e.key !== this.entry.key);
    } else {
      other.put(this.entry);
      const at = m.entries.findIndex((e) => e.key === this.entry.key || (this.entry.dedupeId !== undefined && e.dedupeId === this.entry.dedupeId));
      if (at >= 0) m.entries[at] = this.entry;
      else m.entries.push(this.entry);
    }
    r.outbox.refresh();
  }
  toString = () => `otherTab(${this.remove ? "remove" : "put"} ${this.entry.key})`;
}

const keyArb = fc.constantFrom("k0.0", "k0.1", "k1.0", "k1.1", "k2.2", "n0.0", "n1.1");
/** Runs a command, then checks the invariants, so a bad intermediate state cannot hide behind a later fix-up. */
function checked(cmd: Cmd): Cmd {
  return {
    check: (m) => cmd.check(m),
    run: (m, r) => {
      cov.note(`cmd: ${cmd.constructor.name}`);
      cmd.run(m, r);
      invariants(m, r);
    },
    toString: () => cmd.toString(),
  };
}

const commandArb: fc.Arbitrary<Cmd>[] = [
  entryArb.map((e) => new PutCmd(e)),
  fc.tuple(keyArb, fc.integer({ min: 0, max: 9 }), fc.option(fc.boolean(), { nil: undefined })).map(([k, a, s]) => new UpdateCmd(k, a, s)),
  keyArb.map((k) => new RetryCmd(k)),
  keyArb.map((k) => new RemoveCmd(k)),
  fc.tuple(entryArb, fc.boolean()).map(([e, rm]) => new OtherTabCmd(e, rm)),
];

function setup(): { model: Model; real: Real } {
  const store = new MemoryStore();
  const outbox = new Outbox(store);
  const emitted = { n: 0 };
  outbox.subscribe(() => {
    emitted.n += 1;
  });
  return { model: { entries: [] }, real: { outbox, store, emitted } };
}

/** After every command: memory == model == what a freshly loaded page would read. */
function invariants(m: Model, r: Real): void {
  expect(stored(r.outbox.list())).toEqual(stored(m.entries));
  expect(stored(new Outbox(r.store).list())).toEqual(stored(m.entries));
  const keys = r.outbox.list().map((e) => e.key);
  expect(new Set(keys).size).toBe(keys.length);
  const ids = r.outbox.list().flatMap((e) => (e.dedupeId === undefined ? [] : [e.dedupeId]));
  expect(new Set(ids).size).toBe(ids.length);
  for (const e of r.outbox.list()) {
    expect(r.outbox.get(e.key)).toBe(e);
    if (e.dedupeId !== undefined) expect(r.outbox.find(e.dedupeId)).toBe(e);
  }
  // A read with nothing new must not wake subscribers or swap the snapshot.
  const snapshot = r.outbox.list();
  const n = r.emitted.n;
  r.outbox.refresh();
  expect(r.outbox.list()).toBe(snapshot);
  expect(r.emitted.n).toBe(n);
}

describe("Outbox (model-based)", () => {
  it("matches a FIFO model across put/update/retry/remove/other-tab sequences, after every step, and survives a reload", () => {
    fc.assert(
      fc.property(fc.commands(commandArb.map((a) => a.map(checked)), { maxCommands: 40 }), (cmds) => {
        fc.modelRun(setup, cmds);
      }),
      fcParams(),
    );
  });

  afterAll(() => {
    cov.expectReached([
      "cmd: PutCmd", "cmd: UpdateCmd", "cmd: RetryCmd", "cmd: RemoveCmd", "cmd: OtherTabCmd",
      "state: same key replaced", "state: dedupeId replaced in place", "state: three or more queued", "state: marked stuck",
      "illegal: update an unknown key", "illegal: retry an unknown key", "illegal: remove an unknown key",
    ]);
  });
});

describe("Outbox ordering and durability (properties)", () => {
  const distinct = fc.uniqueArray(entryArb, { selector: (e) => e.key, maxLength: 12 }).filter((es) => {
    const ids = es.flatMap((e) => (e.dedupeId === undefined ? [] : [e.dedupeId]));
    return new Set(ids).size === ids.length;
  });

  test.prop([distinct], fcParams())("entries come back in the order they were enqueued, after a reload", (entries) => {
    const store = new MemoryStore();
    const outbox = new Outbox(store);
    for (const e of entries) outbox.put(e);
    expect(new Outbox(store).list().map((e) => e.key)).toEqual(entries.map((e) => e.key));
  });

  test.prop([distinct, fc.nat(), fc.integer({ min: 0, max: 3 })], fcParams())(
    "replacing an entry keeps its queue position (a changed body never jumps the queue)",
    (entries, at, version) => {
      fc.pre(entries.length > 0);
      const store = new MemoryStore();
      const outbox = new Outbox(store);
      for (const e of entries) outbox.put(e);
      const target = entries[at % entries.length] as OutboxEntry;
      outbox.put({ ...target, key: `${target.key}~${version}`, body: { v: version } });
      const keys = outbox.list().map((e) => e.key);
      expect(keys).toHaveLength(entries.length + (target.dedupeId === undefined ? 1 : 0));
      if (target.dedupeId !== undefined) expect(keys[at % entries.length]).toBe(`${target.key}~${version}`);
      else expect(keys.at(-1)).toBe(`${target.key}~${version}`);
    },
  );

  test.prop([distinct, fc.nat()], fcParams())("remove deletes exactly one entry and leaves the order of the rest alone", (entries, at) => {
    fc.pre(entries.length > 0);
    const outbox = new Outbox(new MemoryStore());
    for (const e of entries) outbox.put(e);
    const gone = entries[at % entries.length] as OutboxEntry;
    outbox.remove(gone.key);
    expect(outbox.list().map((e) => e.key)).toEqual(entries.filter((e) => e !== gone).map((e) => e.key));
  });

  test.prop([distinct, entryArb], fcParams())("a failed write (quota) throws and leaves memory and store exactly as they were", (entries, extra) => {
    const inner = new MemoryStore();
    let full = false;
    const store: KeyValueStore = {
      getItem: (k) => inner.getItem(k),
      removeItem: (k) => inner.removeItem(k),
      setItem: (k, v) => {
        if (full) throw new DOMException("quota", "QuotaExceededError");
        inner.setItem(k, v);
      },
    };
    const outbox = new Outbox(store);
    for (const e of entries) outbox.put(e);
    const before = outbox.list();
    const raw = inner.getItem(STORAGE_KEY);
    let notified = 0;
    outbox.subscribe(() => (notified += 1));
    full = true;
    expect(() => outbox.put({ ...extra, key: "never-stored", dedupeId: undefined })).toThrow();
    const first = entries[0];
    if (first !== undefined) {
      expect(() => outbox.update(first.key, { attempts: 99 })).toThrow();
      expect(() => outbox.remove(first.key)).toThrow();
    }
    expect(outbox.list()).toBe(before);
    expect(inner.getItem(STORAGE_KEY)).toBe(raw);
    expect(notified).toBe(0);
  });
});

describe("Outbox.read (fuzz)", () => {
  const validEntry = entryArb.map((e) => ({ ...e, path: `/api/${e.path.split("/api/")[1] ?? ""}` }));
  const garbageItem = fc.oneof(fc.jsonValue(), fc.record({ key: fc.jsonValue(), kind: fc.jsonValue(), method: fc.jsonValue(), path: fc.jsonValue(), createdAt: fc.jsonValue(), attempts: fc.jsonValue(), meta: fc.jsonValue() }));

  // Everything about the entry is right except where it points: only same-origin /api/ paths may ever be replayed.
  const wrongPath = entryArb.chain((e) => fc.string({ maxLength: 20 }).filter((p) => !p.startsWith("/api/")).map((path) => ({ ...e, path })));

  test.prop([fc.array(fc.oneof(validEntry, garbageItem, wrongPath), { maxLength: 12 })], fcParams())(
    "any array in the store loads without throwing; only well-formed entries survive, in order, with /api/ paths",
    (items) => {
      const store = new MemoryStore();
      store.setItem(STORAGE_KEY, JSON.stringify(items));
      const list = new Outbox(store).list();
      for (const e of list) {
        expect(typeof e.key).toBe("string");
        expect(e.key).not.toBe("");
        expect(e.path.startsWith("/api/")).toBe(true);
        expect(["POST", "PUT"]).toContain(e.method);
        expect(typeof e.meta).toBe("object");
        expect(items).toContainEqual(expect.objectContaining({ key: e.key }));
      }
      const wellFormed = items.filter((i) => typeof i === "object" && i !== null && "key" in i && typeof i.key === "string" && i.key !== "" && "path" in i && typeof i.path === "string" && i.path.startsWith("/api/") && "method" in i && (i.method === "POST" || i.method === "PUT") && "kind" in i && typeof i.kind === "string" && "createdAt" in i && typeof i.createdAt === "number" && "attempts" in i && typeof i.attempts === "number" && "meta" in i && typeof i.meta === "object" && i.meta !== null && (!("stuck" in i) || i.stuck === undefined || typeof i.stuck === "boolean"));
      expect(list.map((e) => e.key)).toEqual(wellFormed.map((i) => (i as { key: string }).key));
    },
  );

  test.prop([fc.string({ unit: "binary", maxLength: 200 }), fc.jsonValue()], fcParams())("garbage or non-array JSON in the store is an empty outbox, never an exception", (text, json) => {
    for (const raw of [text, JSON.stringify(json)]) {
      const store = new MemoryStore();
      store.setItem(STORAGE_KEY, raw);
      expect(() => new Outbox(store).list()).not.toThrow();
    }
  });
});
