# Mutation testing

> Fleet standard, section 4 (`.claude/rules/fleet/property-and-fuzz-testing.md`, wave 2). Tool: StrykerJS with
> `@stryker-mutator/vitest-runner`, config in `stryker.config.json`. It measures whether the tests in `PBT.md`
> and the example tests would notice a bug: each mutant is a small change to `src/` (a flipped condition, an
> emptied string, `>` for `>=`), and a mutant that no test fails on "survived".

## How to run

```bash
npm run test:mutation          # = make mutation: incremental run against reports/stryker-incremental.json
npx stryker run --force        # every mutant again (what the weekly job does)
npx stryker run --mutate src/lib/log.ts --incrementalFile reports/probe.json   # one file, own baseline
STRYKER_SHARD=lib npx stryker run stryker.shard.config.mjs                   # one CI shard (runner|outbox|lib|api|ui|scripts)
```

The HTML report lands in `reports/mutation/mutation.html` (the JSON next to it); `reports/` is gitignored. A full
run takes about 50 minutes on a GitHub runner and well over an hour on a busy laptop; the incremental run only
retests mutants in changed code or covered by changed tests.

What is mutated: every `src/**/*.ts` that is not a test, `src/test/**` (test support), a `.d.ts` or `types.ts`, and
`scripts/lib/*.mjs` (the built-output contract of `scripts/check-pwa.mjs`, shard `scripts`). Measured on its own
(`npx stryker run --mutate scripts/lib/pwaContract.mjs`): 583 mutants, 88.54 after the first round of tests, 94.18 after the
second (534 killed, 29 survived, 4 no coverage). The survivors are optional chaining on values the fixture always has, the
string literals of the paths probed offline (`/`, `/task`... answer the same page), error texts of the fake worker scope, and
the fake `net` flag (the network is only ever switched off); none changes a verdict about a real `dist/`.
React components (`*.tsx`) and `main.tsx` are not: their logic was pulled into the `.ts` modules on purpose (see
`PBT.md`), and mutating JSX doubled the run for markup the screen tests pin by role and text. Static mutants
(module-level constants evaluated once at import) are ignored (`ignoreStatic`): each one reruns the whole suite
and they were 12% of the mutants for 55% of the time.

## CI

| Where | What | Gate |
|---|---|---|
| `ci.yml` job `mutation-shard` (matrix `runner`, `outbox`, `lib`, `api`, `ui`, `scripts`), every pull request | `npx stryker run stryker.shard.config.mjs --incremental`, restoring `reports/stryker-incremental.json` from this branch's cache, else develop's | none per shard (`break: null`), 30-minute timeout each |
| `ci.yml` job `mutation`, after the shards | `node scripts/mutation-score.mjs` over the six JSON reports | total score below `thresholds.break` fails |
| `mutation-weekly.yml`, Sundays 04:00 UTC and on demand | `npx stryker run --force` on develop, saves the result as the develop cache key | `thresholds.break`; a scheduled failure opens the `harness:red` issue |

The shards exist because a full run does not fit the 30-minute budget on one runner. They are balanced by the
number of tests covering each shard's mutants: `commands.ts` and the outbox modules are covered by every screen
test, so each is a shard of its own (`stryker.shard.config.mjs`). The `ui` shard is "everything else", so a new
folder under `src/` is never left out.

## Score

thresholds: high 90, low 75, **break 86** (the measured score, floored; never lower it).

Measured on 2026-12-19 locally (`npm run test:mutation` over a full `--force` baseline): 3370 mutants in 41 files,
667 static mutants ignored, 13 runtime errors not counted. The five CI shards on a cold cache measured 86.95 (a few
mutants flip between killed and timed out with the host's load); `break` is the floor of the lower one.

| Folder | Score | Killed | Timeout | Survived | No coverage |
|---|---|---|---|---|---|
| `src/api` | 81.84 | 300 | 2 | 62 | 5 |
| `src/app` | 88.14 | 52 | 0 | 4 | 3 |
| `src/features/receiving` | 79.23 | 145 | 0 | 27 | 11 |
| `src/features/station` | 91.55 | 65 | 0 | 5 | 1 |
| `src/features/task` | 95.12 | 117 | 0 | 6 | 0 |
| `src/features/yard` | 84.37 | 502 | 0 | 84 | 9 |
| `src/lib` (runner, outbox, scan, log, problem...) | 89.36 | 605 | 0 | 59 | 13 |
| `src/lib/barcode` | 88.14 | 96 | 8 | 13 | 1 |
| `src/lib/gs1` | 90.27 | 422 | 5 | 37 | 9 |
| `src/pwa` | 77.27 | 17 | 0 | 2 | 3 |
| **total** | **86.84** | 2321 | 15 | 299 | 55 |

History: 78.3 at the first measurement (property tests skipped, see below), 85.2 with the seed fixed and the first
round of new tests, 86.84 after the second round (`commandsRequest.test.ts`, `scanCopy.test.ts`, the near-miss and
oracle properties listed in `PBT.md`).

## Pitfall that hid every property test (fixed)

`@fast-check/vitest` names a `test.prop` "`<label> (with seed=<seed>)`". With a random seed the name differs between
Stryker's dry run and each mutant run, Stryker's test filter then matches nothing, and every `test.prop` is silently
skipped for every mutant: the first measurement (78.3%) counted only the example tests and the `it()`-wrapped
models. `src/test/fastCheck.ts` now fixes the seed whenever `STRYKER_MUTATOR_WORKER` is set (Stryker's workers),
which keeps the names and makes the run deterministic. Any new property must take its parameters from
`fcParams()`.

## Surviving mutants

Classes of the survivors that remain, and what was done:

1. **Operator copy in the message tables** (`src/api/problemMessages.ts`, `receivingMessages.ts`, `yardMessages.ts`,
   `src/features/yard/yardSettled.ts`, `src/features/receiving/receivingSettled.ts`, `yardFormat.ts`): a sentence
   replaced by `""` or another wording. The properties check that every message is speakable (real words, no leaked
   JS) and the screen tests pin the strings of the main paths; the rest of the table is not pinned word for word on
   purpose (copy changes with the operators' feedback). Weak oracle by choice: 78 of the 299 survivors are in these six files
   (string-literal mutants are 90 of 299 overall, the warning texts passed to `log.warn` included).
2. **Defensive branches no input reaches** (`?? 0` on typed-array reads in `idempotency.ts`, `own()` fallbacks,
   `catch` blocks of `JSON.parse` on strings this code just built): kept, the standard forbids deleting defensive
   code for the score.
3. **Request builders' optional fields** (`src/api/*.ts`, `checkInRules.ts`): an optional field always or never
   sent when it is empty. Partly killed by the round-trip properties; the rest are fields the stub and the services
   treat the same whether absent or empty.
4. **GS1 parser edge branches** (`src/lib/gs1/parse.ts`, 90%): alternative code paths that reach the same typed
   result (an early return for a length the later check refuses too).
5. **Equivalent mutants**, below.

No-coverage mutants (55) are in code no unit test runs: the service worker registration's error path
(`src/pwa/register.ts`), `defaultStore()`'s `localStorage` probe (`src/lib/storage.ts`, jsdom always has it) and the
`useStation` / `useServices` guards used outside their providers.

### Equivalent mutants (no test can tell them apart)

| File:line | Mutator | Why it is equivalent |
|---|---|---|
| `src/lib/log.ts:16` | ConditionalExpression `false` / StringLiteral `""` on `typeof value === "string"` | a string then falls to `String(value)`, which is the same string |
| `src/lib/log.ts:22` | `value === null` / `typeof ... !== "object"` variants for `null` and numbers | `JSON.stringify(null)` and `String(null)` are both `"null"`; the same for numbers and booleans |
| `src/lib/scan.ts` (`reset`) | BlockStatement / assignment of `lastValue = ""` | with `lastAt = -Infinity` no later scan is ever inside the window, whatever `lastValue` holds |
| `src/lib/commands.ts:136` | removing `this.outbox.retry(entry.key)` on a stuck re-tap | the `put` right after it writes the same reset entry (attempts 0, not stuck) |
| `src/features/station/stationState.ts:82` | `raw === null` -> `false` | `JSON.parse(null)` is `null`, reading `.station` of it throws, the `catch` returns the same empty state |
| `src/features/station/stationState.ts:76` | `useStation` guard | the hook outside its provider is a programming error with no test path (no screen renders without `StationProvider`) |
| `src/lib/idempotency.ts:13` | the `randomUUID` branch forced either way | both paths produce a valid, random v4 key; jsdom has `randomUUID`, the fallback is covered by its own property |
| `src/lib/commands.ts:261` | `if (persisted)` -> `true` before `outbox.remove` | a fire-and-forget command is never in the outbox, and `remove` of an absent key does nothing |
| `src/lib/connectivity.ts:44` | `if (online)` -> `true` | resetting "reachable" while the browser is offline is invisible: `isOnline()` is false either way, and going online resets it anyway |
