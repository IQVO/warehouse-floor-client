import { describe, expect, it } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { CommandRunner, type CommandSpec, type Outcome } from "./commands";
import { Connectivity } from "./connectivity";
import { Outbox } from "./outbox";
import { MemoryStore } from "./storage";
import { fcParams } from "../test/fastCheck";

type Mode = "ok" | "conflict" | "unavailable" | "down";

interface Call {
  key: string;
  path: string;
  body: string;
  /** The entry's attempt counter as the outbox showed it when the request left. */
  attempts: number | undefined;
}

/**
 * A device with a CommandRunner, an outbox on a persisted store and a scripted network. Every request is checked as
 * it leaves, because the interesting violations (an old command overtaken, a key sent again after its final answer,
 * one key with two bodies) are visible only there.
 */
class Device {
  readonly store = new MemoryStore();
  readonly connectivity = new Connectivity(true);
  outbox = new Outbox(this.store);
  runner: CommandRunner;
  mode: Mode = "ok";
  readonly calls: Call[] = [];
  readonly violations: string[] = [];
  /** Every key ever minted. */
  readonly issued: string[] = [];
  /** Keys that got a final answer (2xx or 4xx) and how many times. */
  readonly answered = new Map<string, number>();
  /** Keys the runner dropped on purpose because the same action came back with a different body. */
  readonly superseded = new Set<string>();
  private readonly bodies = new Map<string, string>();
  private readonly lastAttempts = new Map<string, number>();
  private readonly wasStuck = new Set<string>();
  private readonly maxAttempts: number;
  /** >0 while two commands overlap. */
  racing = 0;
  /**
   * Keys re-sent after being marked stuck, while a flush and a tap overlapped (see PBT.md, observation 1): the tap
   * decided from an entry read before the flush gave up. Same key, so harmless, but the attempt counter passes the cap.
   */
  readonly raced = new Set<string>();

  constructor(maxAttempts: number) {
    this.maxAttempts = maxAttempts;
    this.runner = this.makeRunner();
  }

  private makeRunner(): CommandRunner {
    return new CommandRunner({
      outbox: this.outbox,
      connectivity: this.connectivity,
      fetchFn: () => this.fetch as unknown as typeof fetch,
      newKey: () => {
        const key = `key-${this.issued.length + 1}`;
        this.issued.push(key);
        return key;
      },
      maxAttempts: this.maxAttempts,
    });
  }

  /** A page reload: new in-memory objects over the same persisted store. In-flight requests are not carried over. */
  reload(): void {
    this.outbox = new Outbox(this.store);
    this.runner = this.makeRunner();
  }

  private readonly fetch = async (input: string, init: RequestInit): Promise<Response> => {
    const key = new Headers(init.headers).get("Idempotency-Key") ?? "";
    const body = typeof init.body === "string" ? init.body : "";
    const entries = this.outbox.list();
    const at = entries.findIndex((e) => e.key === key);
    const entry = entries[at];
    this.calls.push({ key, path: input, body, attempts: entry?.attempts });

    if (this.answered.has(key)) this.violations.push(`${key} was sent again after its final answer`);
    const seen = this.bodies.get(key);
    if (seen !== undefined && seen !== `${input} ${body}`) this.violations.push(`${key} was sent with two different requests`);
    this.bodies.set(key, `${input} ${body}`);

    if (entry !== undefined) {
      // FIFO: when a command leaves, everything queued before it is stuck (stuck entries wait for the operator).
      const blocker = entries.slice(0, at).find((e) => e.stuck !== true);
      // (Two commands issued in the same tick have no meaningful order between them: not checked while racing.)
      if (blocker !== undefined && this.racing === 0) this.violations.push(`${key} left while older ${blocker.key} was still deliverable`);
      if (entry.stuck === true) {
        // A stuck entry is only ever sent again by the operator's re-tap, which clears the flag first.
        if (this.racing > 0) this.raced.add(key);
        else this.violations.push(`${key} was sent while stuck, without a re-tap`);
      }
      // Retry accounting: attempts rise by exactly one per request; only a stuck entry's re-tap starts again from 1.
      const last = this.lastAttempts.get(key);
      const ok = last === undefined ? entry.attempts === 1 : entry.attempts === last + 1 || (this.wasStuck.has(key) && entry.attempts === 1);
      if (!ok) this.violations.push(`${key} attempts went ${String(last)} -> ${entry.attempts}`);
      this.lastAttempts.set(key, entry.attempts);
      this.wasStuck.delete(key);
    }

    await Promise.resolve(); // let a concurrent command interleave while the request is "on the wire"
    switch (this.mode) {
      case "down":
        throw new TypeError("Failed to fetch");
      case "unavailable":
        return new Response("upstream", { status: 503 });
      case "conflict":
        this.answered.set(key, (this.answered.get(key) ?? 0) + 1);
        return new Response(JSON.stringify({ type: "https://errors.example/task-already-completed", title: "Done", status: 409 }), { status: 409 });
      case "ok":
        this.answered.set(key, (this.answered.get(key) ?? 0) + 1);
        return new Response(null, { status: 204 });
    }
  };

  /** Submits and notes a deliberate re-key: the same action still pending with a different body drops the old key. */
  submit(spec: CommandSpec): Promise<Outcome> {
    const before = this.outbox.find(spec.dedupeId ?? "");
    if (before !== undefined && JSON.stringify(before.body) !== JSON.stringify(spec.body)) this.superseded.add(before.key);
    return this.runner.submit(spec);
  }

  spec(action: number, variant: number): CommandSpec {
    return { kind: "complete", path: `/api/fulfillment-execution/tasks/t-${action}/completions`, body: { v: variant }, dedupeId: `complete:t-${action}`, meta: { taskId: `t-${action}` } };
  }

  /** Remember which entries gave up, so a later restart from attempt 1 is known to be an operator's re-tap. */
  noteStuck(): void {
    for (const e of this.outbox.list()) if (e.stuck === true) this.wasStuck.add(e.key);
  }

  /** Called after every command. */
  check(): void {
    this.noteStuck();
    expect(this.violations).toEqual([]);
    const list = this.outbox.list();
    // Persisted == in memory (a reload would find exactly this).
    expect(JSON.parse(JSON.stringify(new Outbox(this.store).list()))).toEqual(JSON.parse(JSON.stringify(list)));
    // One entry per key and per logical action.
    expect(new Set(list.map((e) => e.key)).size).toBe(list.length);
    const ids = list.flatMap((e) => (e.dedupeId === undefined ? [] : [e.dedupeId]));
    expect(new Set(ids).size).toBe(ids.length);
    for (const e of list) {
      // stuck <=> the cap was hit: auto-retry gave up exactly there (a raced key may have gone past it).
      if (this.raced.has(e.key)) expect(e.stuck === true).toBe(true);
      else {
        expect(e.attempts).toBeLessThanOrEqual(this.maxAttempts);
        expect(e.stuck === true).toBe(e.attempts >= this.maxAttempts);
      }
    }
    // No loss, no duplication: every key is in exactly one place, queued OR answered OR deliberately superseded.
    for (const key of this.issued) {
      const queued = list.some((e) => e.key === key);
      const answered = this.answered.get(key) ?? 0;
      expect(answered).toBeLessThanOrEqual(1);
      if (this.superseded.has(key)) expect(queued).toBe(false);
      else expect(Number(queued) + answered).toBe(1);
    }
  }
}

type Cmd = fc.AsyncCommand<object, Device>;

/** A command that can also run without its own assertions (they assume it is the only one in flight). */
interface Acting extends Cmd {
  act(d: Device): Promise<void>;
  /** The dedupeId a Submit works on; a Flush has none. */
  readonly dedupeId?: string;
}

class Submit implements Acting {
  readonly action: number;
  readonly variant: number;
  readonly dedupeId: string;
  constructor(action: number, variant: number) {
    this.action = action;
    this.variant = variant;
    this.dedupeId = `complete:t-${action}`;
  }
  check = () => true;
  async act(d: Device): Promise<void> {
    await d.submit(d.spec(this.action, this.variant));
  }
  async run(_m: object, d: Device): Promise<void> {
    const spec = d.spec(this.action, this.variant);
    const before = d.outbox.find(spec.dedupeId ?? "");
    const minted = d.issued.length;
    const wasOnline = d.connectivity.isBrowserOnline();
    const sentBefore = d.calls.length;
    const idle = d.outbox.list().every((e) => e.stuck === true || e.key === before?.key);
    const mode = d.mode;

    const result = await d.submit(spec);

    const sameBody = before !== undefined && JSON.stringify(before.body) === JSON.stringify(spec.body);
    // Idempotency: the same pending action with the same body keeps its key and mints nothing new.
    if (sameBody) expect(d.issued.length).toBe(minted);
    else expect(d.issued.length).toBe(minted + 1);
    if (result.state === "queued") expect(d.outbox.get(result.key)).toBeDefined();
    if (sameBody && result.state === "queued") expect(result.key).toBe(before.key);

    if (!wasOnline) {
      // Browser offline: queued with no request at all.
      expect(result).toMatchObject({ state: "queued", reason: "offline" });
      expect(d.calls.length).toBe(sentBefore);
    } else if (idle) {
      // Nothing deliverable ahead of it: the outcome is a function of the network alone.
      const expected = { ok: "done", conflict: "problem", unavailable: "queued", down: "queued" }[mode];
      expect(result.state).toBe(expected);
      if (mode === "down") expect(result).toMatchObject({ reason: "unreachable" });
      if (mode === "unavailable") expect(result).toMatchObject({ reason: "unavailable" });
    }
    d.check();
  }
  toString = () => `submit(action ${this.action}, body v${this.variant})`;
}

class Flush implements Acting {
  check = () => true;
  async act(d: Device): Promise<void> {
    await d.runner.flush();
  }
  async run(_m: object, d: Device): Promise<void> {
    const queuedBefore = d.outbox.list().filter((e) => e.stuck !== true).length;
    const online = d.connectivity.isBrowserOnline();
    await d.runner.flush();
    // A pass over a healthy network delivers everything that was not stuck.
    if (d.mode === "ok" || d.mode === "conflict") {
      if (queuedBefore > 0 && online) expect(d.outbox.list().every((e) => e.stuck === true)).toBe(true);
    }
    d.check();
  }
  toString = () => "flush()";
}

class SetMode implements Cmd {
  readonly mode: Mode;
  constructor(mode: Mode) {
    this.mode = mode;
  }
  check = () => true;
  run(_m: object, d: Device): Promise<void> {
    d.mode = this.mode;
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
  run(_m: object, d: Device): Promise<void> {
    d.connectivity.setBrowserOnline(this.online);
    return Promise.resolve();
  }
  toString = () => `browserOnline=${String(this.online)}`;
}

class Reload implements Cmd {
  check = () => true;
  run(_m: object, d: Device): Promise<void> {
    d.reload();
    d.check();
    return Promise.resolve();
  }
  toString = () => "reload()";
}

/** Two operator taps (or a tap and the timer's flush) in flight at once. */
class Concurrent implements Cmd {
  readonly a: Acting;
  readonly b: Acting;
  constructor(a: Acting, b: Acting) {
    this.a = a;
    this.b = b;
  }
  check = () => true;
  async run(_m: object, d: Device): Promise<void> {
    // Known gap (PBT.md, observation 1): a tap on an action that a flush is delivering right now is sent a second
    // time after the answer. That pair is run one after the other here and pinned by the `it.fails` test below.
    const flushVsTap = [this.a, this.b].some((c) => c instanceof Flush) && [this.a, this.b].some((c) => c.dedupeId !== undefined && d.outbox.find(c.dedupeId) !== undefined);
    if (flushVsTap) {
      await this.a.act(d);
      d.noteStuck();
      await this.b.act(d);
      d.check();
      return;
    }
    d.racing += 1;
    try {
      await Promise.all([this.a.act(d), this.b.act(d)]);
    } finally {
      d.racing -= 1;
    }
    d.check();
  }
  toString = () => `concurrently(${this.a.toString()}, ${this.b.toString()})`;
}

const action = fc.integer({ min: 0, max: 2 });
const variant = fc.integer({ min: 0, max: 1 });
const submit: fc.Arbitrary<Submit> = fc.tuple(action, variant).map(([a, v]) => new Submit(a, v));
const commandArb: fc.Arbitrary<Cmd>[] = [
  submit,
  submit,
  fc.constant(new Flush()),
  fc.constantFrom<Mode>("ok", "conflict", "unavailable", "down").map((m) => new SetMode(m)),
  fc.boolean().map((o) => new SetOnline(o)),
  fc.constant(new Reload()),
  fc.tuple(fc.oneof(submit as fc.Arbitrary<Acting>, fc.constant<Acting>(new Flush())), submit).map(([a, b]) => new Concurrent(a, b)),
];

describe("CommandRunner + Outbox (model-based, offline/online/failing network)", () => {
  it("never loses, duplicates or reorders a command, and never re-keys a pending action, across any enqueue/flush/fail sequence", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 4 }), fc.commands(commandArb, { maxCommands: 30 }), async (maxAttempts, cmds) => {
        const device = new Device(maxAttempts);
        await fc.asyncModelRun(() => ({ model: {}, real: device }), cmds);

        // Liveness: bring the network back, flush, and re-tap whatever gave up. Nothing may stay behind.
        device.connectivity.setBrowserOnline(true);
        device.mode = "ok";
        await device.runner.flush();
        for (const e of [...device.outbox.list()]) {
          if (e.stuck !== true) continue;
          const spec = { kind: e.kind, path: e.path, ...(e.body === undefined ? {} : { body: e.body }), ...(e.dedupeId === undefined ? {} : { dedupeId: e.dedupeId }), meta: e.meta };
          const result: Outcome = await device.runner.submit(spec);
          expect(result.state).toBe("done");
        }
        expect(device.outbox.list()).toEqual([]);
        device.check();
        // Exactly one final answer per surviving action, each under the key it was first queued with.
        for (const key of device.issued) {
          if (!device.superseded.has(key)) expect(device.answered.get(key)).toBe(1);
        }
      }),
      fcParams(),
    );
  });
});

describe("CommandRunner known gap (observation 1)", () => {
  // Shrunk by fast-check from the model above. A tap on an action while the periodic flush is delivering it:
  // the flush gets the answer and clears the entry, then the tap (which read the entry before) sends it again with
  // the same key. fulfillment-execution ignores Idempotency-Key on station/task routes, so that can be applied twice.
  // `it.fails` flips to a failure the day this is fixed: delete `.fails` then.
  it.fails("does not send an action again after a concurrent flush already got its answer", async () => {
    const device = new Device(8);
    device.connectivity.setBrowserOnline(false);
    await device.submit(device.spec(0, 0));
    device.connectivity.setBrowserOnline(true);
    await Promise.all([device.runner.flush(), device.submit(device.spec(0, 0))]);
    expect(device.calls).toHaveLength(1);
  });
});

describe("CommandRunner (properties)", () => {
  const body = fc.jsonValue();
  const statuses = fc.constantFrom(200, 201, 204, 400, 404, 409, 422, 429, 500, 502, 503, 504);

  test.prop([statuses, fc.string({ unit: "binary", maxLength: 120 }), fc.option(fc.string({ maxLength: 40 }), { nil: null })], fcParams())(
    "any answer body yields a typed outcome, never an exception, and a final answer leaves the outbox",
    async (status, text, date) => {
      const outbox = new Outbox(new MemoryStore());
      const noBody = status === 204;
      const runner = new CommandRunner({
        outbox,
        connectivity: new Connectivity(true),
        fetchFn: () => (async () => new Response(noBody ? null : text, { status, headers: date === null ? {} : { Date: date } })) as unknown as typeof fetch,
        newKey: () => "k",
      });
      const result = await runner.submit({ kind: "x", path: "/api/x", body: { a: 1 }, dedupeId: "x" });
      expect(["done", "problem", "queued"]).toContain(result.state);
      const retryable = [429, 500, 502, 503, 504].includes(status);
      expect(result.state === "queued").toBe(retryable);
      expect(outbox.list()).toHaveLength(retryable ? 1 : 0);
      if (result.state === "done") expect(status).toBeLessThan(300);
      if (result.state === "problem") expect(result.problem.status).toEqual(expect.any(Number));
    },
  );

  test.prop([body, body], fcParams())("the same action with an equal body reuses its key; a different body gets a new one", async (b1, b2) => {
    const outbox = new Outbox(new MemoryStore());
    let n = 0;
    const runner = new CommandRunner({
      outbox,
      connectivity: new Connectivity(false),
      fetchFn: () => (async () => new Response(null, { status: 204 })) as unknown as typeof fetch,
      newKey: () => `k${++n}`,
    });
    const spec = (b: unknown): CommandSpec => ({ kind: "x", path: "/api/x", body: b, dedupeId: "x" });
    const first = await runner.submit(spec(b1));
    const again = await runner.submit(spec(b1));
    const other = await runner.submit(spec(b2));
    expect(first).toMatchObject({ state: "queued", key: "k1" });
    expect(again).toMatchObject({ state: "queued", key: "k1" });
    const sameJson = JSON.stringify(b1 ?? null) === JSON.stringify(b2 ?? null);
    expect(other).toMatchObject({ state: "queued", key: sameJson ? "k1" : "k2" });
    expect(outbox.list()).toHaveLength(1);
  });
});
