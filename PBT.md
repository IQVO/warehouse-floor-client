# Property-based tests

> Fleet rule: `.claude/rules/fleet/property-and-fuzz-testing.md`. Library: `fast-check` with `@fast-check/vitest`.
> Run: `npm run test:prop` (or `make prop`), runs per property from `FC_RUNS` (default 200; `make prop` and the CI job
> `prop-fuzz` use 2000, `fuzz-nightly.yml` uses 50000). Replay a failure with `FC_SEED=<seed> npm run test:prop`
> (fast-check prints the seed and the shrunk counterexample). `npm test` runs the same files at 200 runs.

Every property was checked by breaking the code under test by hand (75 mutations, all killed; the script is not part of
the repo, the list is in "Mutation check" below).

## Properties

| File | Under test | Properties |
|---|---|---|
| `src/lib/outbox.prop.test.ts` | `Outbox` | **Model-based** (`fc.commands`: put, update, retry, remove, another tab writes + refresh), invariants after EVERY step: list == FIFO model == what a fresh page load reads from the store; unique keys and dedupeIds; `get`/`find` return the listed object; a read with nothing new keeps the snapshot and does not notify. Enqueue order survives a reload; replacing an entry keeps its position; remove changes nothing else; a failed (quota) write throws and leaves memory, store and subscribers untouched. Fuzz: any array/JSON/garbage in the store loads without throwing and keeps only well-formed `/api/` entries, in order. |
| `src/lib/commands.prop.test.ts` | `CommandRunner` + `Outbox` + `Connectivity` | **Model-based** over enqueue / flush / network up-down-503-409 / browser online-offline / reload / two commands at once, with the request checked as it leaves: no command lost or duplicated (every key is queued XOR answered once XOR deliberately superseded by a changed body); a key is never sent after its final answer or with two different requests; the same pending action with the same body keeps its key and mints nothing; FIFO (when a command leaves, everything queued before it is stuck); attempts go up by exactly one per request and restart from 1 only on an operator re-tap of a stuck entry; `stuck <=> attempts >= cap`; a stuck entry is never replayed by `flush`; persisted == in memory; outcome is a function of the network when nothing is ahead of it; after the network returns, flush + re-tap leaves the outbox empty with exactly one answer per surviving action. Plus: any answer body/status yields a typed outcome, retryable statuses are exactly 429/500/502/503/504. |
| `src/lib/outboxMigration.prop.test.ts` | `migrateLegacyPath/Entry`, `Outbox` read | Every legacy route maps to its guideline route for any id (table written independently); idempotent; unknown paths untouched; only `path` changes; loading an old-build outbox keeps keys, bodies and order, rewrites the store once and a second load is a no-op. |
| `src/lib/idempotency.prop.test.ts` | `newIdempotencyKey` | Without `randomUUID` (plain-http RF gun) any 16 bytes make a valid v4 key keeping every non-fixed bit; keys differ when the bytes differ; the platform path never repeats. |
| `src/lib/gs1/gs1.prop.test.ts` | `parseScan`, `parseExpiry`, check digit, `toPickGtin` | Check digit against published examples and an independent implementation; any single wrong digit is caught; `parseScan` never throws on garbage and every result is typed with valid check digits; printed GTIN-8/12/13/14 -> 14-digit form; AIM identifiers (`]E0 ]E4 ]I1 ]C1`) pick the symbology; an SSCC reads the same bare, as `00<sscc>` (identifier stripped by the wedge), `]C1`, and `(00)`; **element strings round-trip** (print any set of 00/01/02/10/17/37 in any AI order with GS after variable fields, `]C1` and bracket form, parse gives the same elements); duplicate AI and the 01/02/00/37 combination rules; `parseExpiry` calendar-valid, GS1 century window, day 00 = end of month, refuses exactly the days the month lacks. |
| `src/lib/barcode/barcode.prop.test.ts` | Code 128 / GS1-128 encoder, `labelBarcodeFor`, `barRuns` | **print -> decode -> `parseScan`**: an SSCC label decodes (reference decoder in `src/test/code128Reference.ts`) as GS1-128 and parses back to the same SSCC with or without `]C1`; an LPN decodes to exactly itself; a wrong check digit is never printed; set B encodes exactly printable ASCII (RangeError otherwise); 11 modules per character (3 bars, 3 spaces), 13 for the stop, check character valid; the bars redraw the symbol exactly inside the quiet zones. |
| `src/lib/scan.prop.test.ts` | `normalizeScan`, `createScanDeduper` | No control character (GS aside), at most 128, trimmed, idempotent; scanner prefix/suffix noise changes nothing; the limit is exact; GS kept. Deduper is **model-based** against a reference (same value within the window = duplicate; reset). |
| `src/lib/problem.prop.test.ts` | `parseProblem`, `problemCode` | Never throws for any status/text/body; any JSON body gives a Problem; round trip of a serialized problem; gateway HTML / empty body still has a status and title; code is the last segment, trailing `/` and `#` ignored. |
| `src/lib/format.prop.test.ts` | `formatCountdown` | `m:ss` shape; parses back to the remaining time rounded UP, never below zero; monotone. |
| `src/lib/log.prop.test.ts` | `sanitizeForLog`, `log` | One line, no control characters, bounded, exact cut at 200; control runs become one space (never fuse tokens); never throws for any value (BigInt, null-prototype, Map, typed arrays...); a forged second log line cannot get through. |
| `src/api/messages.prop.test.ts` | `describeProblem`, `describeReceivingProblem`, `describeYardProblem`, `describeFinding`, `findingFacts`, queued/unsent copy | Any problem (known slug, `Object.prototype` names, binary titles) gets a message an operator can read: valid tone, non-empty words, no `undefined`/`[object`; context tables only add copy; a finding kind known or not has a title/todo/tone; the build has copy for every OpenAPI kind. |
| `src/api/reads.prop.test.ts` | `getJson`, `listOpenReceipts`, yard `listAll` | **Pagination**: pages concatenate to the full list, in order, no gaps, no duplicates, whatever the cursors look like (URL-hostile characters); filters and cursor travel as query parameters; the page bound stops an endless server; a failing page returns the failure, not a partial list. Fuzz: every answer is done / problem / unreachable; a 200 whose JSON is not a page is a handled problem. |
| `src/api/paths.prop.test.ts` | every command builder, read builders | An id never escapes its path segment (`a/b`, `..`, `?`, `#`, CRLF...) and decodes back; every command is a POST through `/api/` with a non-empty Idempotency-Key; the same action twice offline is one saved command, another id another; each pick-scan id is its own command; a lease renewal is never saved. |
| `src/app/settledFallback.prop.test.ts` | `addSettledNotice`, `describeSettled` | Notice list is **model-based**: every distinct message once, repeats counted, never dropped, ids unique; the replayed answer of ANY outcome (done with any JSON, problem, queued, unsent) is described without throwing, and a refusal is never silent. |
| `src/features/receiving/scanToRequest.prop.test.ts` | `buildScanRequest` | Never throws; a GTIN in case/each mode is sent as the 14-digit id with the count exactly as typed (never multiplied); case cap exact; carton labels refused in case/each and item barcodes refused in carton mode; audit lines trimmed or refused; lot and expiry travel with the GTIN. |
| `src/features/equipment/equipmentState.prop.test.ts` | `loadEquipment`, `unitLabel` | Never throws; anything returned is a whole session or none; the saved record reads back equal; one damaged member drops the session, never half-reads it. |
| `src/features/equipment/unitScan.prop.test.ts` | `readUnitCode`, `siteFromLocation` | An accepted unit code fits equipment-management's `UnitCode` pattern and is exactly the cleaned scan; a unit code is used verbatim, scanner noise dropped; a GS1 product or carton barcode is never taken for a unit; the site is always the first segment of the code. |
| `src/features/yard/yardScan.prop.test.ts` | `readYardCode` | Accepted code is printable, within the API limits (64 unit / 128 location) and exactly the cleaned scan; facility codes and unit numbers verbatim; GS1 product/carton barcodes never taken for a door; idempotent. |
| `src/features/station/stationState.prop.test.ts` | `leaseDurationFromClaim`, `loadPersisted`, `parseCapabilities` | Lease length always within min/max and equal to service expiry minus service clock whatever the device clock; any stored text loads into a coherent state, a held task never without its station, save -> load round trip; capabilities split on any separator without empties or duplicates. |
| `src/features/yard/hostlerState.prop.test.ts` | `loadHeld/saveHeld`, `leaseDeadline`, `withTurnAway` | Held move round trip; any stored text loads or is null; deadline independent of device clock skew and monotone; turned-away trucks **model-based** (no plate twice, blank adds none, `blocking` sticky, last message wins). |
| `src/features/task/confirmPlan.prop.test.ts` | `buildConfirmPlan`, `scanMatches` | Unsupported plans say why; what a plan fixes must be scanned exactly (case-insensitive); `toRequest` sends only what was scanned or counted. |
| `src/features/yard/checkInRules.prop.test.ts` | `buildCheckIn`, `buildReject` | **Round trip**: the form state of any valid request builds that same request (trim, capitals, no empty optional field); a seal class without a seal number is dropped; duplicate units, appointment with != 1 trailer, bobtail/pickup with trailers are refused; whatever is accepted obeys the OpenAPI limits. |

Also: `src/test/fastCheck.ts` (the `FC_RUNS` / `FC_SEED` helper), `src/test/code128Reference.ts` (fixed, see Findings).

## Model-based coverage

Wave 2 of the fleet standard (classes A-E, `fc.commands` for every stateful module, generator coverage). Every
model-based test below runs a simplified model next to the real object, checks the return value of every command
and the invariants after every step, includes the illegal operations (unknown key, unknown notice, a second
detach...) with their documented answer (a no-op), and asserts in an `afterAll` that every command ran and every
interesting state was reached across the run (`src/test/modelCoverage.ts`; `fc.statistics` only prints). The
coverage check is skipped below 100 runs, so a `FC_SEED=... FC_RUNS=1` replay of one counterexample still works.
All files match `.prop.test.`, so `npm run test:prop`, `prop-fuzz` (2000 runs) and the nightly (50000) run them.

| Module | Class | Test | Commands (illegal ones in italics) | States the coverage check requires |
|---|---|---|---|---|
| `Outbox` (`src/lib/outbox.ts`) | A | `outbox.prop.test.ts` (wave 1, now with coverage) | put, update, retry, remove, another tab writes + refresh; *update / retry / remove of an unknown key* | same key replaced, dedupeId replaced in place, 3+ queued, marked stuck |
| `CommandRunner` + `Outbox` + `Connectivity`: the outbox replay path | A | **`outboxReplay.model.prop.test.ts`** (new, `fc.scheduler()`) | submit (enqueue, dedupe by action + body), flush (one or two at once), two fresh taps at once, banner retry, banner discard, network ok/409/503/down, browser online/offline, reload; *retry / discard of an unknown key* | stuck, key reused, changed body re-keyed in place, stuck entry re-tapped, queued offline, older entry drained by a tap, tap held back by an older entry, stuck entry retried from the banner |
| `CommandRunner` (concurrency, no-loss invariants) | A | `commands.prop.test.ts` (wave 1) | submit, flush, network, online, reload, two commands at once (incl. re-taps) | (invariant-only model, see Properties) |
| `Connectivity` (`src/lib/connectivity.ts`) | A | **`connectivity.model.prop.test.ts`** | set browser flag directly or by window event, report reachable / unreachable, subscribe, unsubscribe, detach; *event after detach, unsubscribe twice, detach twice* | online flipped, browser offline, online but unreachable |
| `createScanDeduper` (`src/lib/scan.ts`) | A | **`scanDeduper.model.prop.test.ts`** | scan (value, clock step 0..900 ms), reset; *reset with nothing scanned* | bounce dropped, same value after the window, last ms of the window |
| `addSettledNotice` + dismiss (`SettledNotices` state) | A (reducer) | **`settledNotices.model.prop.test.ts`** | add, dismiss; *dismiss an unknown notice* | repeat counted, 3+ notices, dismissed |
| `withTurnAway` + next truck (`GateScreen` state) | A (reducer) | **`turnAway.model.prop.test.ts`** | turned away (replayed or the form's truck), next truck; *a command without a plate* | plate turned away again, blocking stays after a replayed truck, several plates |
| `stationState` (persisted station/held task), `hostlerState` (held move), `yardPrefs` (`loadYardPrefs`) | B/D | `stationState.prop.test.ts`, `hostlerState.prop.test.ts` | load of any stored text, save -> load round trip | n/a: no command sequence; the state lives in React (`StationProvider`, `useYardPrefs`), whose pure core is what is tested |
| Paged reads (`getJson`, `listOpenReceipts`, yard `listAll`) | B | `reads.prop.test.ts` | n/a: a walker keeps no state between calls; pages concatenate, bound, failure | n/a |
| GS1 / Code 128 / scan normalisation / problem / log / format / idempotency / migration / message tables / request builders / check-in rules / confirm plan / yard scan | B (and D for parsers) | see Properties | n/a | n/a |
| `storage.ts` (`MemoryStore`, `defaultStore`), `receivingModes.ts`, API base constants, `pwa/register.ts`, `main.tsx`, React components | E | none (example tests for the components and the service worker) | wiring, constants or DOM | n/a |

How the outbox replay model works: the model is a FIFO list of `{ action, variant, key, attempts, stuck }`, the key
counter, the browser flag, the network mode and the attempt cap (1-3). For every command it predicts the outcome
the screen gets, the exact requests that leave (Idempotency-Key and body, in order), the answers announced to
`onSettled` (only replays, never the direct answer of a sequential tap), and the queue in memory and in the store.
Every HTTP answer is a promise held by `fc.scheduler()` and released inside the command through `s.waitFor`, so
the two-flushes and two-taps commands are tried under every interleaving fast-check picks. `fc.scheduledModelRun`
was the first choice but deadlocks here: it runs each command as a scheduled task and the scheduler will not
release the answers that task awaits; `fc.asyncModelRun` with `s.waitFor` per command gives the same exploration.

The two-taps command is limited to two FRESH actions (neither queued). A concurrent re-tap of a queued or stuck
action reads the queue while the other tap is still changing it, so its outcome depends on that timing, not on the
model; `commands.prop.test.ts` keeps covering that case with its no-loss / no-duplicate invariants.

Each new model was broken by hand and failed with a shrunk sequence, then reverted: flush replays a stuck entry
(shrunk to 6 steps); a tap ignores an older entry that failed (5); stuck one attempt late (4); a 409 replay not
announced (7); `remove` of an unknown key notifies (2); `retry` keeps the attempt count (`otherTab(put), retry`);
`setBrowserOnline(true)` keeps "unreachable" (`reportUnreachable(), set(online)`); listeners notified without a
change; detach leaves the offline listener (`detach(), event(offline)`); a repeat moves the notice to the end; ids
from the list length (`add, add, dismiss(#0), add`); blocking not sticky; a plate listed twice; the dedupe window
off by one (`scan(B,+0), scan(B,+9)` with a 9 ms window). Two hand mutations survived and are equivalent: the
re-tap's `outbox.retry(key)` (the `put` right after it writes the same reset entry) and the deduper's reset
clearing `lastValue` (with `lastAt = -Infinity` no scan is ever inside the window).

### Stateless gaps closed in wave 2 (found by the mutation run, see MUTATION.md)

| File | Kind (Hughes) | Property |
|---|---|---|
| `src/lib/log.prop.test.ts` | reference oracle, postcondition | an `Error` is `name: message`; a plain object is its JSON (never `[object Object]`); exactly 200 characters stay whole, 201 are cut and marked; `log.<level>` writes one `[floor] ...` line to `console.<level>`, values joined by one space |
| `src/features/station/stationState.prop.test.ts` | invariant (near-miss fuzz) | a stored state with ONE field of the wrong type (station, its id, the held task, its id, its lease numbers, the occupant) drops exactly the part that holds it |
| `src/features/yard/hostlerState.prop.test.ts` | invariant, round trip | a wrong move / id / destination loses the held move, a wrong unit or deadline only that field; `saveHeld` stores exactly the JSON and `null` removes the key |
| `src/lib/commandsRequest.test.ts` (examples) | postcondition | headers and body as they leave, the stored entry's exact keys, the connectivity signal, fire-and-forget commands never touch the outbox or the replay listeners, `start()`'s reconnect/interval/stop, the stored-entry guard field by field |
| `src/features/task/scanCopy.test.ts` (examples) | postcondition | every pick-refusal reason gets its words |

Test support fixed with them: `fcParams()` pins the seed under StrykerJS (`STRYKER_MUTATOR_WORKER`), because a
random seed in the `test.prop` name made Stryker skip every property test for every mutant; and the saved-action
label generator in `messages.prop.test.ts` no longer produces the leaked-JS tokens it then forbids (prop-fuzz
found `"NaN"` at 2000 runs: the copy echoed the caller's own label, the code was right).

## Not covered, and why

- React screens and components (`*.tsx`): the logic that matters was pulled into the pure modules above; DOM snapshots of random data are noise. The existing Testing Library tests stay.
- `public/sw.js` and `build/precacheManifest.ts`: the service worker is hand-written JS evaluated in a `node:vm` sandbox by `src/pwa/sw.test.ts`; a property over fetch events needs a fake worker scope that is not worth building yet.
- `Connectivity`: two booleans; its behavior is exercised through the runner model (offline / unreachable / reachable).
- Live timers (`CommandRunner.start`, lease renewal loops): need fake timers; the runner model drives `flush()` directly, which is what the timer calls.
- `scripts/stub-api.mjs` and the Playwright flows: test infrastructure, not shipped code.
- Real service behavior (idempotency-key honoring, 409 replays): the runner is tested against a scripted network; the contract with the services is theirs (Schemathesis, their own tests).

## Findings (fixed, one commit each, with the shrunk counterexample as an example-based regression test)

1. `sanitizeForLog` threw `TypeError` for a null-prototype object holding a BigInt (`JSON.stringify` threw, then `String()` threw): a warning logged from a `catch` block became an exception. Now falls back to `[unprintable value]`.
2. Lookups of server-sent strings in plain-object tables returned `Object.prototype` members: a problem `type` ending in `/constructor`, a finding kind `toString`, a move reason `constructor` gave a function instead of the generic copy (the operator saw `undefined`). `rejectionText` already guarded this; the guard is now shared (`src/lib/own.ts`) by `describeProblem`, `describeReceivingProblem`, `describeYardProblem`, `describeFinding`, `reasonText`, `purposeText`.
3. `describeProblem` turned a service title of only dots/spaces (`" . "`) into the whole message `"."`; now the plain "refused that request" wording.
4. `listOpenReceipts` and the yard list walker threw `TypeError` on a 200 whose body is not a page (`{}`, `null`, a string from a proxy), which the screens (`.then` with no `catch`) never handled. Now a 502-shaped problem, like a 200 that is not JSON.
5. `describeYardSettled` / `describeReceivingSettled` threw `TypeError` on a replayed 2xx whose body lacked the expected fields (inside the settled listener: the entry had already left the outbox, so the operator never heard the answer), and a check-out answered with a non-object read "undefined was checked out". Now one fixed "accepted, but its answer could not be read" notice.
6. Test support, not shipped code: `src/test/code128Reference.ts` decoded the digit pair `99` in set C as a switch to set C instead of data, so SSCCs with a `99` pair failed print -> decode. Fixed to the ISO/IEC 15417 rules; the encoder was right.

## Observations (contract-level; no code changed)

1. **A tap that races a flush sends the command twice.** If the operator re-taps an action (same dedupeId, same body) while the periodic or reconnect `flush()` is delivering that very entry, `submit` waits for the flush, then transmits its stale copy of the entry again after the answer was recorded and the entry removed. Same Idempotency-Key, but `fulfillment-execution` ignores the key on station/task routes, so e.g. a second `task-claims` could claim another task. Pinned by an `it.fails` test in `commands.prop.test.ts` (delete `.fails` when fixed); the model runs that pair one after the other. A fix needs a decision (what outcome does the second tap get: the in-flight one?).
2. In the same race a stuck entry can be sent once more and ends with `attempts` above the cap (`stuck` stays true). Same key, harmless, but `attempts <= cap` does not hold under concurrency; the model records it instead of failing. Two commands issued in the same tick have no defined order between them (not checked).
3. `YARD_LIST_MAX_PAGES` (10 x 500) truncates a yard list silently: unlike the receipts list it returns no `nextCursor`, so a site with more than 5000 visits/trailers/moves shows a short list as if complete.
4. `readYardCode` accepts a malformed GS1-128 string with a known prefix (`]C1` + a truncated element) verbatim as a spot/door/unit code, because only `unknown-symbology`, `too-long` and `empty` count as "not a yard label". The service will refuse it; the operator is told late.
5. `Outbox.update` / `retry` on a key that is not queued still rewrites the store and notifies subscribers (`remove` guards this). Harmless; noted because a failing quota write then throws for a no-op.
6. Dedupe ids are built as `kind:idA:idB` (`receive-scan:<receiptId>:<scanId>`, `yard-check-in:<siteId>:<plate>`). If an id can contain `:`, two different actions can share a dedupeId and the second replaces or merges with the first. Ids today come from the services (ULID/UUID) and the client (UUID), none with `:`; a plate or site code typed by a clerk could. `sameBody` is also `JSON.stringify` equality, so the same body with its keys in another order counts as changed and mints a new key (the old entry is dropped; if its request had already been applied with the answer lost, both could apply). Builders emit keys in a fixed order, so this is latent.
7. `GateScreen` calls `gateDoneMessage(kind, outcome.data)` on live answers with the same unchecked cast fixed in the replay path (finding 5); not changed here (component).
8. **A tap's own answer is also announced as a replay** when another tap races it. Two taps on different actions
   at once: the second tap drains the first one's entry (it is older) through the replay path, so the first answer
   reaches the first screen as its direct result AND every `onSettled` listener as a replayed answer (a screen whose
   listener claims that command can show it twice). Found by `outboxReplay.model.prop.test.ts` (the model allows it
   for the two tapped keys only), pinned by an `it.fails` test there. A fix needs a decision on which path owns the
   answer of a command that is being awaited by its tap.
9. **The periodic flush runs while the browser says offline.** `submit` checks `isBrowserOnline()` before draining,
   `flush()` (the 5 s timer in `start()`, the "Send now" button) does not: offline, every tick spends one attempt per
   entry at the head of the queue, so after `maxAttempts` x `retryIntervalMs` (8 x 5 s = 40 s) without a network the
   head entry turns stuck and waits for the operator although the device never had a chance to send it. The model
   pins today's behaviour (flush offline counts an attempt); not changed, because the stuck banner timing is visible.

10. **Idempotency-Key on station/task routes: the contract is met, the behaviour is the service's.** The API contract test
    (`src/api/contract.test.ts`, see `docs/docs/development/testing.md`) shows every command the client sends carries an
    `Idempotency-Key` that fits the OpenAPI `IdempotencyKey` parameter (required on every POST, 1-128 printable ASCII)
    and a body the spec accepts, so Observation 1 is not a contract violation of the client. Whether
    `fulfillment-execution` honours the key on `task-claims` and the other station/task routes is its behaviour and is
    not visible to a contract test; the `it.fails` pin of Observation 1 is untouched and no behaviour changed.
11. **Two producers leave their request objects open.** The `fulfillment-execution` and `yard-management` request schemas
    do not set `additionalProperties: false` (inbound-receiving does), so a field the client invented would pass the
    contract test on those routes (a mutation adding one to `check-ins` survived). The services may still refuse it; a
    closed schema in their specs would let this test catch it. `AnyTaskType` also still omits `BREAK_CASE` (ADR 0054),
    which the client handles but never claims; the contract test names that gap and goes red if the spec adds it.

## Mutation check

Each property group fails (and shrinks to a small case) when the code under test is broken, e.g.: outbox enqueue LIFO / replace moves to the back / snapshot before persist / read accepts any path / `retry` keeps `stuck`; runner always mints a new key / `sameBody` ignores the body / a failed older entry no longer blocks / `flush` continues after a failure / stuck off by one / 500 not retryable / final answer keeps the entry / `flush` resends stuck / re-tap keeps attempts; check-digit weights / variable-measure digit / century window / day 00 / duplicate AI / SSCC check skipped; scan trim, 128 limit, GS stripped; deduper window and reset; `Math.floor` for `ceil`; log separators, cut at 200; problem status / `#` tail / detail; Code 128 checksum weight / DEL / unchecked SSCC / quiet-zone offset; migration target / anchor / touched fields; cursor not encoded / last page dropped / filter forgotten / network error rethrown; scan request multiplies / cap off by one / carton accepts GTIN / audit untrimmed; yard scan accepts GS1 / unit limit; lease minimum / device clock; held without station; capabilities dedupe; turn-away dedupe / sticky; notice counts / replaces; confirm case sensitivity / empty bins; check-in capitals / seal class / duplicate unit / appointment trailers; settled unreadable guard; path segment not encoded; renewal persisted; pick-scan dedupe without scan id; idempotency variant and version bits.
