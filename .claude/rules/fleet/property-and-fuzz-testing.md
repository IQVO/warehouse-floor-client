---
paths:
  - "**/*.prop.test.ts"
  - "**/*.prop.test.tsx"
  - "Makefile"
  - ".github/workflows/fuzz-nightly.yml"
---

# Fleet rule: property-based and fuzz tests

Every application carries both kinds of test. Example-based tests pin the cases someone thought of; these pin the ones nobody did.

- **Library (one, no alternatives):** `fast-check` with `@fast-check/vitest`. REST contract fuzzing stays with Schemathesis in the services; these tests cover what it cannot reach from a client: parsers, mappers of service answers, the outbox and the runner that replays it.
- **Names and places:** `*.prop.test.ts(x)` next to the code, in the same vitest project as the unit tests, so `npm test` and the coverage gate already run them (200 runs per property). `npm run test:prop` runs only them, with `FC_RUNS` (default 200) setting the runs per property. `src/test/fastCheck.ts` is the one helper: `fcParams()` reads `FC_RUNS` and `FC_SEED`.
- **What to fuzz:** every function that reads text or JSON the outside world produced: scans, barcodes, problem+JSON, service answers (feed `fc.jsonValue()` / `fc.anything()`), persisted state read back after a reload. The contract is "never throws an untyped error, answers a typed or handled result".
- **What to model:** the outbox and the command runner as a state machine (`fc.commands`): FIFO order, one key per pending action, no loss and no duplicate across enqueue / flush / fail / reload sequences. Check the invariants after every step, not at the end.
- **Round trips:** print -> decode -> `parseScan` for everything the app prints as a barcode; format -> parse; save -> load.
- **A property must be able to fail.** Before opening the PR, break the code under test by hand (invert a guard, change an off-by-one) and confirm the property fails and shrinks to a small case, then revert. A property that restates the implementation is not a property; a check digit computed by the code and checked by the code proves nothing, so test it against published vectors or an independent implementation.
- **Never loosen a property to make it pass.** A failing property is a finding: report it, fix the code in its own commit, and commit the shrunk counterexample as an example-based regression test. A finding that needs a contract decision goes in `PBT.md` under Observations (pin it with `it.fails` if it can be shown deterministically).
- **Gates:** the CI job `prop-fuzz` runs `npm run test:prop` at `FC_RUNS=2000` on every PR; `fuzz-nightly.yml` runs it at 50000 and opens the `harness:red` issue on a failure (never blocks a PR). fast-check prints the seed and the shrunk counterexample; replay with `FC_SEED=<seed>`.
- Document what is covered and what is not in `PBT.md`.
