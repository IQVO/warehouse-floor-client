import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fc } from "@fast-check/vitest";
import { CommandRunner, type Outcome } from "./commands";
import { Connectivity } from "./connectivity";
import { Outbox } from "./outbox";
import { MemoryStore } from "./storage";
import { fcParams, fcRuns } from "../test/fastCheck";

/*
 * Model-based test of the outbox replay path (enqueue / flush / fail / retry / dedupe / discard / reload) with
 * `fc.commands` + `fc.asyncModelRun` and `fc.scheduler()`: every HTTP answer is a promise released by fast-check's
 * scheduler (`s.waitFor` inside each command), so the commands that run two things at once (two flushes, two taps
 * on different actions) are tried under many interleavings. (`fc.scheduledModelRun` runs each command as a
 * scheduled task and cannot release the answers a command awaits inside it: it deadlocks here.)
 *
 * The model is a plain FIFO list of { action, variant, key, attempts, stuck } plus the network the scripted
 * server is in. It predicts, for every command: the returned outcome, the exact requests that leave (key and
 * body, in order), the answers announced to `onSettled`, and the queue a fresh page load would read.
 */

type Mode = "ok" | "conflict" | "unavailable" | "down";
const ACTIONS = 3;

interface MEntry {
  action: number;
  variant: number;
  key: string;
  attempts: number;
  stuck: boolean;
}

interface Model {
  queue: MEntry[];
  minted: number;
  online: boolean;
  mode: Mode;
  cap: number;
  /** Requests the model expects, in order: `key body`. */
  sent: string[];
  /** Final answers the model expects announced on a replay: `key state`. */
  settled: string[];
}

interface Real {
  store: MemoryStore;
  connectivity: Connectivity;
  outbox: Outbox;
  runner: CommandRunner;
  mode: Mode;
  sent: string[];
  settled: string[];
  wire: (call: () => Response) => Promise<Response>;
  /** Runs an operation while the scheduler releases the answers it waits for, in the scheduler's order. */
  settle: <T>(p: Promise<T>) => Promise<T>;
  newRunner: () => void;
}

const pathOf = (action: number) => `/api/fulfillment-execution/tasks/t-${action}/completions`;
const dedupeOf = (action: number) => `complete:t-${action}`;
const bodyOf = (variant: number) => JSON.stringify({ v: variant });
const specOf = (action: number, variant: number) => ({ kind: "complete", path: pathOf(action), body: { v: variant }, dedupeId: dedupeOf(action), meta: { taskId: `t-${action}` } });

/** Which commands ran and which states were reached, across every run (generator coverage, STANDARD 2.6). */
const seen = new Map<string, number>();
const note = (label: string) => seen.set(label, (seen.get(label) ?? 0) + 1);

/** One attempt as the model sees it: final answers leave the queue, a failure counts towards the cap. */
function deliver(m: Model, e: MEntry, announce: boolean): "final" | "retry" {
  e.attempts += 1;
  m.sent.push(`${e.key} ${bodyOf(e.variant)}`);
  if (m.mode === "ok" || m.mode === "conflict") {
    m.queue = m.queue.filter((x) => x !== e);
    if (announce) m.settled.push(`${e.key} ${m.mode === "ok" ? "done" : "problem"}`);
    return "final";
  }
  if (e.attempts >= m.cap) {
    e.stuck = true;
    note("state: stuck");
  }
  return "retry";
}

/** flush(): oldest first, stuck entries skipped, stop at the first one that still cannot be delivered. */
function modelFlush(m: Model): void {
  for (const e of [...m.queue]) {
    if (e.stuck) continue;
    if (deliver(m, e, true) === "retry") return;
  }
}

/** submit(): the entry is saved (same key for the same body, a new key in place for a changed one) before sending. */
function modelEnqueue(m: Model, action: number, variant: number): MEntry {
  const at = m.queue.findIndex((e) => e.action === action);
  const old = m.queue[at];
  if (old !== undefined && old.variant === variant) {
    note("state: key reused");
    if (old.stuck) {
      note("state: stuck entry re-tapped");
      old.attempts = 0;
      old.stuck = false;
    }
    return old;
  }
  m.minted += 1;
  const fresh: MEntry = { action, variant, key: `key-${m.minted}`, attempts: 0, stuck: false };
  if (old !== undefined) {
    note("state: changed body re-keyed in place");
    m.queue[at] = fresh;
  } else m.queue.push(fresh);
  return fresh;
}

function expectedOutcome(m: Model, result: "final" | "retry", key: string): Partial<Outcome> {
  if (result === "final") return m.mode === "ok" ? { state: "done", status: 204 } : { state: "problem", status: 409 };
  return { state: "queued", key, reason: m.mode === "down" ? "unreachable" : "unavailable" };
}

/** After every command: memory == model == what a fresh page load reads, plus the request and announcement logs. */
function invariants(m: Model, r: Real): void {
  const shape = (list: readonly { key: string; attempts: number; stuck?: boolean; body?: unknown }[]) =>
    list.map((e) => ({ key: e.key, attempts: e.attempts, stuck: e.stuck === true, body: JSON.stringify(e.body) }));
  const want = m.queue.map((e) => ({ key: e.key, attempts: e.attempts, stuck: e.stuck, body: bodyOf(e.variant) }));
  expect(shape(r.outbox.list())).toEqual(want);
  expect(shape(new Outbox(r.store).list())).toEqual(want);
  expect(r.sent).toEqual(m.sent);
  expect(r.settled).toEqual(m.settled);
  for (const e of m.queue) {
    expect(e.attempts).toBeLessThanOrEqual(m.cap);
    expect(e.stuck).toBe(e.attempts >= m.cap);
  }
  expect(new Set(m.queue.map((e) => e.action)).size).toBe(m.queue.length);
}

type Cmd = fc.AsyncCommand<Model, Real>;

class Submit implements Cmd {
  readonly action: number;
  readonly variant: number;
  constructor(action: number, variant: number) {
    this.action = action;
    this.variant = variant;
  }
  check = () => true;
  async run(m: Model, r: Real): Promise<void> {
    const e = modelEnqueue(m, this.action, this.variant);
    let want: Partial<Outcome>;
    if (!m.online) {
      // Browser offline: saved, and nothing at all is sent (not even the older entries).
      note("state: queued offline");
      want = { state: "queued", key: e.key, reason: "offline" };
    } else {
      // FIFO: every deliverable older entry goes first; one that fails holds this one back.
      let blocked = false;
      for (const older of m.queue.slice(0, m.queue.indexOf(e))) {
        if (older.stuck) continue;
        note("state: older entry drained by a tap");
        if (deliver(m, older, true) === "retry") {
          blocked = true;
          break;
        }
      }
      if (blocked) {
        note("state: tap held back by an older entry");
        want = { state: "queued", key: e.key, reason: "unavailable" };
      } else want = expectedOutcome(m, deliver(m, e, false), e.key);
    }
    expect(await r.settle(r.runner.submit(specOf(this.action, this.variant)))).toMatchObject(want);
    invariants(m, r);
  }
  toString = () => `submit(t-${this.action}, v${this.variant})`;
}

class Flush implements Cmd {
  readonly times: number;
  constructor(times: number) {
    this.times = times;
  }
  check = () => true;
  async run(m: Model, r: Real): Promise<void> {
    // Two overlapping flushes (the timer and the operator's "send now") are one pass: nothing is sent twice.
    modelFlush(m);
    await r.settle(Promise.all(Array.from({ length: this.times }, () => r.runner.flush())));
    invariants(m, r);
  }
  toString = () => (this.times === 1 ? "flush()" : `flush() x${this.times} at once`);
}

/** Two taps on different actions in flight at once; the scheduler decides which answer comes back first. */
class TwoTaps implements Cmd {
  readonly a: Submit;
  readonly b: Submit;
  constructor(a: Submit, b: Submit) {
    this.a = a;
    this.b = b;
  }
  /*
   * Two FRESH taps (neither action queued yet). A concurrent re-tap of a queued or stuck action reads the queue at a
   * moment the other tap is still changing it, so its outcome depends on that timing, not on the model: the runner
   * model in commands.prop.test.ts covers it with no-loss / no-duplicate invariants (PBT.md, observations 1-2).
   */
  check = (m: Readonly<Model>) => this.a.action !== this.b.action && !m.queue.some((e) => e.action === this.a.action || e.action === this.b.action);
  async run(m: Model, r: Real): Promise<void> {
    const ea = modelEnqueue(m, this.a.action, this.a.variant);
    const eb = modelEnqueue(m, this.b.action, this.b.variant);
    const mine = new Set([ea.key, eb.key]);
    const finals = new Map<string, "final" | "retry">();
    const sentBefore = m.sent.length;
    if (m.online) {
      // Together they drain the queue up to the later of the two, in order, stopping at the first failure.
      const last = Math.max(m.queue.indexOf(ea), m.queue.indexOf(eb));
      for (const e of m.queue.slice(0, last + 1)) {
        if (e.stuck) continue;
        const res = deliver(m, e, !mine.has(e.key));
        finals.set(e.key, res);
        if (res === "retry") break;
      }
    }
    const settledBefore = r.settled.length;
    const [ra, rb] = await r.settle(Promise.all([r.runner.submit(specOf(this.a.action, this.a.variant)), r.runner.submit(specOf(this.b.action, this.b.variant))]));
    for (const [e, got] of [[ea, ra], [eb, rb]] as const) {
      const res = finals.get(e.key);
      if (!m.online) expect(got).toMatchObject({ state: "queued", key: e.key, reason: "offline" });
      else if (res === undefined) expect(got).toMatchObject({ state: "queued", key: e.key, reason: "unavailable" });
      else if (res === "final") expect(got).toMatchObject(expectedOutcome(m, res, e.key));
      else expect(got).toMatchObject({ state: "queued", key: e.key });
    }
    // A tap's own answer may ALSO be announced as a replay when the other tap's drain delivered it (PBT.md,
    // observation 8): allowed for these two keys only, once at most, and only for an answer they really got.
    const extra = r.settled.splice(settledBefore).filter((s) => {
      const key = s.split(" ")[0] ?? "";
      if (!mine.has(key)) return true;
      expect(finals.get(key)).toBe("final");
      note("state: tap answer also announced as a replay");
      return false;
    });
    r.settled.push(...extra);
    // Requests: the same set the model predicts; their order is the scheduler's business, not the model's.
    const fresh = r.sent.splice(sentBefore);
    expect([...fresh].sort()).toEqual(m.sent.slice(sentBefore).sort());
    r.sent.push(...m.sent.slice(sentBefore));
    invariants(m, r);
  }
  toString = () => `concurrently(${this.a.toString()}, ${this.b.toString()})`;
}

/** The stuck banner's "Try again": same key, fresh round. On a key that is not queued it changes nothing. */
class Retry implements Cmd {
  readonly pick: number;
  constructor(pick: number) {
    this.pick = pick;
  }
  check = () => true;
  run(m: Model, r: Real): Promise<void> {
    const e = m.queue[this.pick];
    if (e === undefined) note("illegal: retry an unknown key");
    else {
      if (e.stuck) note("state: stuck entry retried from the banner");
      e.attempts = 0;
      e.stuck = false;
    }
    r.outbox.retry(e?.key ?? `missing-${this.pick}`);
    invariants(m, r);
    return Promise.resolve();
  }
  toString = () => `retry(#${this.pick})`;
}

/** The stuck banner's "Discard". On a key that is not queued it is silent: no write, no notification. */
class Discard implements Cmd {
  readonly pick: number;
  constructor(pick: number) {
    this.pick = pick;
  }
  check = () => true;
  run(m: Model, r: Real): Promise<void> {
    const e = m.queue[this.pick];
    let notified = 0;
    const off = r.outbox.subscribe(() => (notified += 1));
    r.outbox.remove(e?.key ?? `missing-${this.pick}`);
    off();
    if (e === undefined) note("illegal: discard an unknown key");
    m.queue = m.queue.filter((x) => x !== e);
    expect(notified).toBe(e === undefined ? 0 : 1);
    invariants(m, r);
    return Promise.resolve();
  }
  toString = () => `discard(#${this.pick})`;
}

class SetNetwork implements Cmd {
  readonly mode: Mode;
  constructor(mode: Mode) {
    this.mode = mode;
  }
  check = () => true;
  run(m: Model, r: Real): Promise<void> {
    m.mode = this.mode;
    r.mode = this.mode;
    return Promise.resolve();
  }
  toString = () => `network=${this.mode}`;
}

class SetOnline implements Cmd {
  readonly online: boolean;
  constructor(online: boolean) {
    this.online = online;
  }
  check = () => true;
  run(m: Model, r: Real): Promise<void> {
    m.online = this.online;
    r.connectivity.setBrowserOnline(this.online);
    return Promise.resolve();
  }
  toString = () => `browserOnline=${String(this.online)}`;
}

/** A page reload: new outbox and runner over the same store. Keys, attempts and stuck flags survive. */
class Reload implements Cmd {
  check = () => true;
  run(m: Model, r: Real): Promise<void> {
    r.newRunner();
    invariants(m, r);
    return Promise.resolve();
  }
  toString = () => "reload()";
}

function setup(s: fc.Scheduler, cap: number): () => { model: Model; real: Real } {
  return () => {
    const store = new MemoryStore();
    const real: Real = {
      store,
      connectivity: new Connectivity(true),
      outbox: new Outbox(store),
      runner: undefined as unknown as CommandRunner,
      mode: "ok",
      sent: [],
      settled: [],
      // The answer is decided when the request leaves; the scheduler decides when it arrives.
      wire: (call) => s.schedule(Promise.resolve(), "answer").then(call),
      settle: (p) => s.waitFor(p),
      newRunner: () => {
        real.outbox = new Outbox(store);
        let minted = Number(store.getItem("test.minted") ?? "0");
        real.runner = new CommandRunner({
          outbox: real.outbox,
          connectivity: real.connectivity,
          maxAttempts: cap,
          newKey: () => {
            minted += 1;
            store.setItem("test.minted", String(minted));
            return `key-${minted}`;
          },
          fetchFn: () =>
            (async (input: string, init: RequestInit) => {
              real.sent.push(`${new Headers(init.headers).get("Idempotency-Key") ?? ""} ${String(init.body)}`);
              expect(input.startsWith("/api/")).toBe(true);
              const mode = real.mode;
              return real.wire(() => {
                if (mode === "down") throw new TypeError("Failed to fetch");
                if (mode === "unavailable") return new Response("upstream", { status: 503 });
                if (mode === "conflict") return new Response(JSON.stringify({ type: "https://errors.example/task-already-completed", title: "Done", status: 409 }), { status: 409 });
                return new Response(null, { status: 204 });
              });
            }) as unknown as typeof fetch,
        });
        real.runner.onSettled((entry, outcome) => {
          real.settled.push(`${entry.key} ${outcome.state}`);
          return true;
        });
      },
    };
    real.newRunner();
    return { model: { queue: [], minted: 0, online: true, mode: "ok", cap, sent: [], settled: [] }, real };
  };
}

/** Wraps a command to count it, so the coverage check can prove each one ran. */
function counted(name: string, arb: fc.Arbitrary<Cmd>): fc.Arbitrary<Cmd> {
  return arb.map((cmd) => ({
    check: (m: Model) => cmd.check(m),
    run: async (m: Model, r: Real) => {
      note(`cmd: ${name}`);
      await cmd.run(m, r);
    },
    toString: () => cmd.toString(),
  }));
}

const action = fc.integer({ min: 0, max: ACTIONS - 1 });
const variant = fc.integer({ min: 0, max: 1 });
const submit = fc.tuple(action, variant).map(([a, v]) => new Submit(a, v));
const pick = fc.integer({ min: 0, max: ACTIONS });
const commandArb: fc.Arbitrary<Cmd>[] = [
  counted("submit", submit),
  counted("submit", submit),
  counted("flush", fc.integer({ min: 1, max: 2 }).map((n) => new Flush(n))),
  counted("two taps", fc.tuple(submit, submit).map(([a, b]) => new TwoTaps(a, b))),
  counted("retry", pick.map((p) => new Retry(p))),
  counted("discard", pick.map((p) => new Discard(p))),
  counted("network", fc.constantFrom<Mode>("ok", "conflict", "unavailable", "down").map((md) => new SetNetwork(md))),
  counted("online", fc.boolean().map((o) => new SetOnline(o))),
  counted("reload", fc.constant(new Reload())),
];

describe("Outbox replay (model with a scheduler: enqueue / flush / fail / retry / dedupe / discard / reload)", () => {
  // The runner logs every failed attempt; thousands of them would drown the report.
  beforeAll(() => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  it("predicts every outcome, request, announcement and stored queue, whatever order the answers arrive in", async () => {
    await fc.assert(
      fc.asyncProperty(fc.scheduler(), fc.integer({ min: 1, max: 3 }), fc.commands(commandArb, { maxCommands: 30, size: "medium" }), async (s, cap, cmds) => {
        await fc.asyncModelRun(setup(s, cap), cmds);
      }),
      fcParams(),
    );
  });

  afterAll(() => {
    vi.restoreAllMocks();
    // Test the generator: every command ran and every interesting state was reached at least once. (Not on a
    // replay of one counterexample: FC_SEED/FC_RUNS below 100 runs too few sequences to reach them all.)
    if (fcRuns() < 100) return;
    const required = [
      "cmd: submit", "cmd: flush", "cmd: two taps", "cmd: retry", "cmd: discard", "cmd: network", "cmd: online", "cmd: reload",
      "state: stuck", "state: key reused", "state: stuck entry re-tapped", "state: changed body re-keyed in place", "state: queued offline",
      "state: older entry drained by a tap", "state: tap held back by an older entry", "state: stuck entry retried from the banner",
      "illegal: retry an unknown key", "illegal: discard an unknown key",
    ];
    expect(required.filter((label) => (seen.get(label) ?? 0) === 0)).toEqual([]);
  });
});

describe("CommandRunner known gap (observation 8)", () => {
  // Shrunk from the model above: two taps on different actions at once. The second tap drains the first one's
  // entry (it is older) through the replay path, so the first tap's answer is returned to its screen AND
  // announced to every `onSettled` listener as if it were a replay. `it.fails` flips the day that changes.
  it.fails("a tap's own answer is not also announced as a replayed answer", async () => {
    const outbox = new Outbox(new MemoryStore());
    let n = 0;
    const runner = new CommandRunner({ outbox, connectivity: new Connectivity(true), newKey: () => `k${++n}`, fetchFn: () => (async () => new Response(null, { status: 204 })) as unknown as typeof fetch });
    const settled: string[] = [];
    runner.onSettled((e) => {
      settled.push(e.key);
      return true;
    });
    const [a, b] = await Promise.all([runner.submit(specOf(0, 0)), runner.submit(specOf(1, 0))]);
    expect([a.state, b.state]).toEqual(["done", "done"]);
    expect(settled).toEqual([]);
  });
});
