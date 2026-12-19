import { afterAll, describe, expect, it } from "vitest";
import { fc } from "@fast-check/vitest";
import type { Message } from "../api/problemMessages";
import { addSettledNotice, type SettledNotice } from "./settledFallback";
import { fcParams } from "../test/fastCheck";
import { modelCoverage } from "../test/modelCoverage";

/*
 * Model-based test of the global notice list (`SettledNotices`): a replayed answer adds a notice through
 * `addSettledNotice`, the operator dismisses one by id (the component's filter). Model: an ordered list of
 * distinct (what, todo) pairs with a counter each. Ids are only required to be unique and stable.
 */

interface Model {
  notices: { what: string; todo: string; times: number }[];
}
interface Real {
  list: SettledNotice[];
}
type Cmd = fc.Command<Model, Real>;
const cov = modelCoverage();

function check(m: Model, r: Real): void {
  expect(r.list.map((n) => ({ what: n.what, todo: n.todo, times: n.times }))).toEqual(m.notices);
  expect(new Set(r.list.map((n) => n.id)).size).toBe(r.list.length);
  for (const n of r.list) expect(n.times).toBeGreaterThanOrEqual(1);
}

class Add implements Cmd {
  readonly message: Message;
  constructor(message: Message) {
    this.message = message;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    const before = new Map(r.list.map((n) => [n.id, n]));
    r.list = addSettledNotice(r.list, this.message);
    const same = m.notices.find((n) => n.what === this.message.what && n.todo === this.message.todo);
    if (same !== undefined) {
      cov.note("state: repeat counted");
      same.times += 1;
    } else {
      if (m.notices.length >= 2) cov.note("state: three or more notices");
      m.notices.push({ what: this.message.what, todo: this.message.todo, times: 1 });
    }
    // Postcondition: no notice already shown changes its id (React keys) or disappears.
    for (const [id, n] of before) expect(r.list.find((x) => x.id === id)?.what).toBe(n.what);
    check(m, r);
  }
  toString = () => `add(${JSON.stringify(this.message.what)}, ${JSON.stringify(this.message.todo)})`;
}

class Dismiss implements Cmd {
  readonly pick: number;
  constructor(pick: number) {
    this.pick = pick;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    const target = r.list[this.pick];
    if (target === undefined) cov.note("illegal: dismiss an unknown notice");
    else cov.note("state: dismissed");
    // What the component does with the dismiss button: an unknown id leaves the list as it is.
    r.list = r.list.filter((n) => n.id !== (target?.id ?? -1));
    if (target !== undefined) m.notices.splice(this.pick, 1);
    check(m, r);
  }
  toString = () => `dismiss(#${this.pick})`;
}

const text = fc.constantFrom("", "A", "B", "Saved action: refused");
const message: fc.Arbitrary<Message> = fc.record({ tone: fc.constantFrom("info" as const, "success" as const, "warning" as const, "danger" as const), what: text, todo: text });
const commands = [cov.counted("add", message.map((msg) => new Add(msg))), cov.counted("add", message.map((msg) => new Add(msg))), cov.counted("dismiss", fc.nat({ max: 4 }).map((i) => new Dismiss(i)))];

describe("Settled notice list (model-based)", () => {
  it("keeps every distinct message once, in arrival order, counts repeats, and ids stay unique and stable", () => {
    fc.assert(
      fc.property(fc.commands(commands, { maxCommands: 40, size: "medium" }), (cmds) => {
        fc.modelRun(() => ({ model: { notices: [] }, real: { list: [] } }), cmds);
      }),
      fcParams(),
    );
  });

  afterAll(() => {
    cov.expectReached(["cmd: add", "cmd: dismiss", "state: repeat counted", "state: three or more notices", "state: dismissed", "illegal: dismiss an unknown notice"]);
  });
});
