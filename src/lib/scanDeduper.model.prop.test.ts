import { afterAll, describe, expect, it } from "vitest";
import { fc } from "@fast-check/vitest";
import { createScanDeduper } from "./scan";
import { fcParams } from "../test/fastCheck";
import { modelCoverage } from "../test/modelCoverage";

/*
 * Model-based test of the scan deduper (one per scan field): scans arrive with a clock that moves forward,
 * the field can be reset. Model: every accepted-or-not scan in a list with its time; a scan is a bounce iff the
 * previous scan (since the last reset) had the same value less than windowMs earlier.
 */

interface Model {
  windowMs: number;
  now: number;
  history: { value: string; at: number }[];
}
interface Real {
  clock: { t: number };
  dedupe: ReturnType<typeof createScanDeduper>;
}
type Cmd = fc.Command<Model, Real>;
const cov = modelCoverage();

class Scan implements Cmd {
  readonly value: string;
  readonly dt: number;
  constructor(value: string, dt: number) {
    this.value = value;
    this.dt = dt;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    m.now += this.dt;
    r.clock.t = m.now;
    const prev = m.history.at(-1);
    const bounce = prev !== undefined && prev.value === this.value && m.now - prev.at < m.windowMs;
    if (bounce) cov.note("state: bounce dropped");
    else if (prev?.value === this.value) cov.note("state: same value after the window");
    if (prev !== undefined && prev.value === this.value && m.now - prev.at === m.windowMs - 1) cov.note("state: last ms of the window");
    m.history.push({ value: this.value, at: m.now });
    expect(r.dedupe.accept(this.value)).toBe(!bounce);
  }
  toString = () => `scan(${JSON.stringify(this.value)}, +${this.dt}ms)`;
}

class Reset implements Cmd {
  check = () => true;
  run(m: Model, r: Real): void {
    if (m.history.length === 0) cov.note("illegal: reset with nothing scanned");
    m.history = [];
    r.dedupe.reset();
  }
  toString = () => "reset()";
}

const commands = [
  cov.counted("scan", fc.tuple(fc.constantFrom("", "A", "B"), fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 20 }), fc.integer({ min: 0, max: 900 }))).map(([v, dt]) => new Scan(v, dt))),
  cov.counted("reset", fc.constant(new Reset())),
];

describe("createScanDeduper (model-based)", () => {
  it("drops exactly the repeats inside the window, whatever the scan/reset sequence", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 20 }), fc.commands(commands, { maxCommands: 40, size: "medium" }), (windowMs, cmds) => {
        const clock = { t: 0 };
        fc.modelRun(() => ({ model: { windowMs, now: 0, history: [] }, real: { clock, dedupe: createScanDeduper(windowMs, () => clock.t) } }), cmds);
      }),
      fcParams(),
    );
  });

  afterAll(() => {
    cov.expectReached(["cmd: scan", "cmd: reset", "state: bounce dropped", "state: same value after the window", "state: last ms of the window", "illegal: reset with nothing scanned"]);
  });
});
