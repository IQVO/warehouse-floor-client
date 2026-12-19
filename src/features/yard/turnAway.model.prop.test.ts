import { afterAll, describe, expect, it } from "vitest";
import { fc } from "@fast-check/vitest";
import type { Message } from "../../api/problemMessages";
import { turnAwayTitle, withTurnAway, type TurnAway } from "./turnAway";
import { fcParams } from "../../test/fastCheck";
import { modelCoverage } from "../../test/modelCoverage";

/*
 * Model-based test of the gate's turned-away trucks (`withTurnAway` reducer in GateScreen): each command is one
 * more refused check-in (replayed or the truck in the form); "next truck" clears the state. Model: the set of plates
 * in the order they were LAST turned away, the last message, and a sticky "the form's own truck" flag.
 */

interface Model {
  plates: string[];
  message: Message | null;
  blocking: boolean;
}
interface Real {
  state: TurnAway | null;
}
type Cmd = fc.Command<Model, Real>;
const cov = modelCoverage();

class TurnedAway implements Cmd {
  readonly plate: string;
  readonly message: Message;
  readonly inForm: boolean;
  constructor(plate: string, message: Message, inForm: boolean) {
    this.plate = plate;
    this.message = message;
    this.inForm = inForm;
  }
  check = () => true;
  run(m: Model, r: Real): void {
    r.state = withTurnAway(r.state, this.plate, this.message, this.inForm);
    if (this.plate === "") cov.note("illegal: command without a plate");
    else {
      if (m.plates.includes(this.plate)) cov.note("state: plate turned away again");
      m.plates = [...m.plates.filter((p) => p !== this.plate), this.plate];
    }
    if (m.blocking && !this.inForm) cov.note("state: blocking stays after a replayed truck");
    m.blocking = m.blocking || this.inForm;
    m.message = this.message;
    if (m.plates.length >= 2) cov.note("state: several plates");
    expect(r.state.tractorPlates).toEqual(m.plates);
    expect(r.state.message).toEqual(m.message);
    expect(r.state.blocking).toBe(m.blocking);
    // The title names exactly the plates on record.
    const title = turnAwayTitle(r.state.tractorPlates);
    for (const p of m.plates) expect(title).toContain(p);
  }
  toString = () => `turnedAway(${JSON.stringify(this.plate)}, inForm=${String(this.inForm)})`;
}

/** The clerk starts the next truck: the screen drops the state (GateScreen sets it to null). */
class NextTruck implements Cmd {
  check = () => true;
  run(m: Model, r: Real): void {
    r.state = null;
    m.plates = [];
    m.message = null;
    m.blocking = false;
    expect(withTurnAway(r.state, "", { tone: "info", what: "w", todo: "t" }, false)).toEqual({ tractorPlates: [], message: { tone: "info", what: "w", todo: "t" }, blocking: false });
  }
  toString = () => "nextTruck()";
}

const message: fc.Arbitrary<Message> = fc.record({ tone: fc.constantFrom("warning" as const, "danger" as const), what: fc.constantFrom("a", "b"), todo: fc.constantFrom("x", "y") });
const commands = [
  cov.counted("turned away", fc.tuple(fc.constantFrom("", "AAA1", "BBB2", "CCC3"), message, fc.boolean()).map(([p, msg, f]) => new TurnedAway(p, msg, f))),
  cov.counted("next truck", fc.constant(new NextTruck())),
];

describe("Turned-away trucks (model-based)", () => {
  it("no plate twice, last turned away last, blank adds none, blocking sticky until the next truck, last message wins", () => {
    fc.assert(
      fc.property(fc.commands(commands, { maxCommands: 30, size: "medium" }), (cmds) => {
        fc.modelRun(() => ({ model: { plates: [], message: null, blocking: false }, real: { state: null } }), cmds);
      }),
      fcParams(),
    );
  });

  afterAll(() => {
    cov.expectReached(["cmd: turned away", "cmd: next truck", "illegal: command without a plate", "state: plate turned away again", "state: blocking stays after a replayed truck", "state: several plates"]);
  });
});
