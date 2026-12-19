import { afterAll, describe, expect, it } from "vitest";
import { fc } from "@fast-check/vitest";
import { Connectivity } from "./connectivity";
import { fcParams } from "../test/fastCheck";
import { modelCoverage } from "../test/modelCoverage";

/*
 * Model-based test of Connectivity: two booleans (the browser's flag, whether the last request reached the edge)
 * and subscribers that hear every change of "online" and nothing else. Commands: the browser goes online/offline
 * (directly or through window events while attached), a request fails / gets an answer, subscribe, unsubscribe,
 * detach. Detached events and an unsubscribed listener must change nothing.
 */

interface Model {
  browser: boolean;
  reachable: boolean;
  /** Notifications each listener should have heard so far; an unsubscribed one stays frozen at its count. */
  heard: { n: number; live: boolean }[];
  attached: boolean;
}
interface Real {
  c: Connectivity;
  target: EventTarget;
  heard: number[];
  unsubscribe: (() => void)[];
  detach: (() => void) | null;
}
type Cmd = fc.Command<Model, Real>;
const cov = modelCoverage();

const online = (m: Model) => m.browser && m.reachable;

/** Applies a change to the model and notifies every live listener when "online" flipped. */
function change(m: Model, apply: () => void): void {
  const before = online(m);
  apply();
  if (online(m) !== before) {
    cov.note("state: online flipped");
    m.heard = m.heard.map((h) => (h.live ? { n: h.n + 1, live: true } : h));
  }
  if (!m.browser) cov.note("state: browser offline");
  if (m.browser && !m.reachable) cov.note("state: online but unreachable");
}

function check(m: Model, r: Real): void {
  expect(r.c.isOnline()).toBe(online(m));
  expect(r.c.isBrowserOnline()).toBe(m.browser);
  m.heard.forEach((h, i) => expect(r.heard[i]).toBe(h.n));
}

class SetBrowser implements Cmd {
  readonly on: boolean;
  readonly viaEvent: boolean;
  constructor(on: boolean, viaEvent: boolean) {
    this.on = on;
    this.viaEvent = viaEvent;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    if (this.viaEvent) {
      // A window event only counts while attached; detached, it is ignored.
      if (m.attached) change(m, () => this.apply(m));
      else cov.note("illegal: event after detach");
      r.target.dispatchEvent(new Event(this.on ? "online" : "offline"));
    } else {
      change(m, () => this.apply(m));
      r.c.setBrowserOnline(this.on);
    }
    check(m, r);
  }
  private apply(m: Model): void {
    m.browser = this.on;
    // A fresh "online" event invites a retry: the edge is assumed reachable again.
    if (this.on) m.reachable = true;
  }
  toString = () => `${this.viaEvent ? "event" : "set"}(${this.on ? "online" : "offline"})`;
}

class Report implements Cmd {
  readonly reached: boolean;
  constructor(reached: boolean) {
    this.reached = reached;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    change(m, () => {
      m.reachable = this.reached;
    });
    if (this.reached) r.c.reportReachable();
    else r.c.reportUnreachable();
    check(m, r);
  }
  toString = () => (this.reached ? "reportReachable()" : "reportUnreachable()");
}

class Subscribe implements Cmd {
  check = () => true;
  run(m: Model, r: Real): void {
    const i = r.heard.length;
    r.heard.push(0);
    m.heard.push({ n: 0, live: true });
    r.unsubscribe.push(
      r.c.subscribe(() => {
        r.heard[i] = (r.heard[i] ?? 0) + 1;
      }),
    );
    check(m, r);
  }
  toString = () => "subscribe()";
}

class Unsubscribe implements Cmd {
  readonly pick: number;
  constructor(pick: number) {
    this.pick = pick;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    const off = r.unsubscribe[this.pick];
    // Unsubscribing twice, or a listener that never existed, is harmless.
    const h = m.heard[this.pick];
    if (off === undefined || h === undefined || !h.live) cov.note("illegal: unsubscribe twice or unknown");
    off?.();
    if (h !== undefined) h.live = false;
    check(m, r);
  }
  toString = () => `unsubscribe(#${this.pick})`;
}

class Detach implements Cmd {
  check = () => true;
  run(m: Model, r: Real): void {
    if (!m.attached) cov.note("illegal: detach twice");
    r.detach?.();
    m.attached = false;
    check(m, r);
  }
  toString = () => "detach()";
}

const commands = [
  cov.counted("set browser", fc.tuple(fc.boolean(), fc.boolean()).map(([on, ev]) => new SetBrowser(on, ev))),
  cov.counted("report", fc.boolean().map((ok) => new Report(ok))),
  cov.counted("subscribe", fc.constant(new Subscribe())),
  cov.counted("unsubscribe", fc.nat({ max: 3 }).map((i) => new Unsubscribe(i))),
  cov.counted("detach", fc.constant(new Detach())),
];

describe("Connectivity (model-based)", () => {
  it("online == browser && reachable after every step, and listeners hear exactly the flips while subscribed", () => {
    fc.assert(
      fc.property(fc.boolean(), fc.commands(commands, { maxCommands: 40, size: "medium" }), (initial, cmds) => {
        const target = new EventTarget();
        const c = new Connectivity(initial);
        const real: Real = { c, target, heard: [], unsubscribe: [], detach: c.attach(target) };
        fc.modelRun(() => ({ model: { browser: initial, reachable: true, heard: [], attached: true }, real }), cmds);
      }),
      fcParams(),
    );
  });

  afterAll(() => {
    cov.expectReached([
      "cmd: set browser", "cmd: report", "cmd: subscribe", "cmd: unsubscribe", "cmd: detach",
      "state: online flipped", "state: browser offline", "state: online but unreachable",
      "illegal: event after detach", "illegal: unsubscribe twice or unknown", "illegal: detach twice",
    ]);
  });
});
