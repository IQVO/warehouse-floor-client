---
id: testing
title: Testing
sidebar_label: Testing
---

# Testing

The test pyramid of a small front end: many fast unit and component tests under
vitest, one hand-run browser flow per slice against an in-memory stub, and CI
gates for lint, file length, the agent guides, types, build and this
documentation site. `npm test` runs with coverage and fails under the
thresholds in `vitest.config.ts` (statements 90, branches 83, functions 91,
lines 94). Beside them the repo has an accessibility job (`a11y`), an API-contract job (`api-contract`), a check of the built
output inside `build`, a `prop-fuzz` job for the property and model-based tests and a `mutation` job that runs StrykerJS on every
pull request (see below). The browser flows are not part of CI.

## The pyramid as it is

| Layer | Tooling | Where | Runs in CI |
|---|---|---|---|
| Unit (pure logic, no React) | vitest, jsdom | `src/lib/*.test.ts`, `src/lib/gs1/gs1.test.ts`, `src/lib/barcode/barcode.test.ts`, `src/api/problemMessages.test.ts`, `src/api/yardManagement.test.ts`, `src/api/equipmentManagement.test.ts`, `src/api/equipmentMessages.test.ts`, `src/features/equipment/unitScan.test.ts`, `src/features/task/confirmPlan.test.ts`, `src/features/yard/checkInRules.test.ts`, `yardFormat.test.ts`, `yardScan.test.ts`, `src/pwa/register.test.ts` | yes (`test`) |
| Property-based (outbox, runner, scans, barcodes, parsers, mappers) | fast-check + `@fast-check/vitest`, jsdom | `src/**/*.prop.test.ts` (listed in `PBT.md`) | yes: inside `test` at 200 runs per property, and `prop-fuzz` at 2000 (`npm run test:prop`, or `make prop`); nightly at 50000 (`fuzz-nightly.yml`) |
| Model-based (outbox replay, runner, connectivity, scan deduper, notice and turn-away state) | fast-check `fc.commands` + `fc.modelRun` / `fc.asyncModelRun` with `fc.scheduler()` | `src/**/*.model.prop.test.ts`, plus the models in `outbox.prop.test.ts` and `commands.prop.test.ts` ("Model-based coverage" in `PBT.md`) | yes, with the property tests |
| Mutation | StrykerJS + `@stryker-mutator/vitest-runner`, every `src/**/*.ts` that is not a test, and `scripts/lib/*.mjs` (the built-output contract) | `stryker.config.json`, `MUTATION.md` | yes: `mutation` on every pull request (incremental, fails under `thresholds.break`); a full run weekly (`mutation-weekly.yml`) |
| Accessibility | axe-core (WCAG 2.x A/AA + best practice) over every screen in each reachable state, plus two floor rules: every control has an accessible name, every touch target is at least 44px | `src/a11y/*.a11y.test.tsx` (oracle `src/test/a11y.ts`) | yes: `a11y` (and inside `test`) |
| Built-output contract + bundle budget | `scripts/check-pwa.mjs` over `dist/`: manifest, `index.html`, stamped service worker, offline fallback, size budget | `scripts/lib/pwaContract.mjs`, `scripts/bundle-budget.json`, pinned by `src/pwa/contract.test.ts` | yes: inside `build` (`npm run check:dist`) |
| API contract | every request the client sends, judged against the producers' OpenAPI documents (`ajv` + `yaml`) | `src/api/contract.test.ts`, oracle `src/test/openapi.ts`, `src/api/openapiOracle.test.ts` | yes: `api-contract` (the producers' `develop` checked out beside this repo) |
| Service worker | vitest, evaluating `public/sw.js` in a `node:vm` sandbox with a fake worker scope and Cache API | `src/pwa/sw.test.ts` | yes (`test`) |
| Component / screen | vitest + Testing Library + user-event | `src/components/ScanInput.test.tsx`, `src/components/StuckOutboxBanner.test.tsx`, `src/features/station/StationScreen.test.tsx`, `src/features/task/TaskScreen.test.tsx`, `src/features/task/PickScan.test.tsx`, `src/features/receiving/ReceivingScreen.test.tsx`, `src/features/yard/GateScreen.test.tsx`, `HostlerScreen.test.tsx`, `DockScreen.test.tsx`, `src/features/equipment/EquipmentCard.test.tsx`, `InspectionScreen.test.tsx`, `src/app/SettledNotices.test.tsx` | yes (`test`) |
| Stub over HTTP | vitest spawning `scripts/stub-api.mjs` on a free port | `src/test/stubApi.test.ts` | yes (`test`) |
| Browser flow | Playwright (Chromium) against `npm run dev` and the stub API | `scripts/e2e-station-flow.mjs`, `scripts/e2e-receiving-flow.mjs`, `scripts/e2e-yard-flow.mjs`, `scripts/e2e-equipment-flow.mjs`, `scripts/e2e-count-flow.mjs` | no, run by hand |
| Static checks | oxlint, `tsc -b --noEmit` (strict, `noUncheckedIndexedAccess`) | whole repo | yes (`lint`, `typecheck`) |
| Production build | `tsc -b && vite build` plus the precache stamp | whole repo | yes (`build`) |
| Docs build | Docusaurus: typecheck and build, which fails on broken links and MDX errors | `docs/` | yes (`docs`) |

Size today (before the property tests, which `PBT.md` counts): 26 test files, 424 tests, all passing. The numbers are the ones `npm test`
prints (`Test Files` / `Tests`), so every `it.each` row counts as a test; the
per-file column is the same run through `--reporter=json`:

| File | Tests |
|---|---|
| `src/api/yardManagement.test.ts` | 43 |
| `src/features/yard/GateScreen.test.tsx` | 35 |
| `src/lib/gs1/gs1.test.ts` | 34 |
| `src/lib/outboxMigration.test.ts` | 33 |
| `src/api/problemMessages.test.ts` | 32 |
| `src/features/task/PickScan.test.tsx` | 24 |
| `src/lib/lib.test.ts` | 21 |
| `src/lib/barcode/barcode.test.ts` | 20 |
| `src/features/receiving/ReceivingScreen.test.tsx` | 18 |
| `src/features/yard/HostlerScreen.test.tsx` | 16 |
| `src/features/task/TaskScreen.test.tsx` | 15 |
| `src/features/yard/checkInRules.test.ts` | 15 |
| `src/app/SettledNotices.test.tsx` | 14 |
| `src/test/stubApi.test.ts` | 14 |
| `src/features/yard/DockScreen.test.tsx` | 13 |
| `src/pwa/sw.test.ts` | 12 |
| `src/components/ScanInput.test.tsx` | 10 |
| `src/features/task/confirmPlan.test.ts` | 10 |
| `src/features/station/StationScreen.test.tsx` | 9 |
| `src/lib/scan.test.ts` | 8 |
| `src/features/yard/yardScan.test.ts` | 7 |
| `src/lib/outboxRetry.test.ts` | 6 |
| `src/features/yard/yardFormat.test.ts` | 4 |
| `src/lib/settledHandled.test.ts` | 4 |
| `src/pwa/register.test.ts` | 4 |
| `src/components/StuckOutboxBanner.test.tsx` | 3 |

The `vitest.config.ts` merges `vite.config.ts` and sets `environment: "jsdom"`,
`globals: true`, `css: false`, `setupFiles: ["./src/test/setup.ts"]` and
`include: ["src/**/*.test.{ts,tsx}"]`. The setup file registers
`@testing-library/jest-dom` matchers and, after every test, unmounts the tree
and clears `localStorage`.

## What the tests pin

| Area | Test | Pinned behaviour |
|---|---|---|
| Idempotency-Key | `src/lib/lib.test.ts` | one key per action; reuse on replay, reload and identical re-tap; new key when the body changes; persisted before the request; FIFO replay stops at the first stuck command; `429/502/503/504` retried, other statuses final |
| Offline shell | `src/pwa/sw.test.ts` | non-GET, `/api/` and cross-origin requests are not intercepted; shell files are cache-first; navigations are network-first with the cached `index.html` as fallback; old `floor-shell-*` caches are deleted on activate |
| Built output | `src/pwa/contract.test.ts` | each manifest, index, precache, offline and budget rule of `scripts/check-pwa.mjs` fails on its own broken fixture and passes on the one the real build plugin stamps |
| API contract | `src/api/contract.test.ts`, `openapiOracle.test.ts` | every command, read, form-built body and value list is accepted by the producer's OpenAPI; the oracle refuses an unknown route, method, query parameter, field, enum value, missing or malformed header |
| Accessibility | `src/a11y/*.a11y.test.tsx`, `oracle.a11y.test.tsx` | no axe violation, a name on every control, 44px touch targets, in every screen state; the oracle reports each known-bad fragment |
| Service worker registration | `src/pwa/register.test.ts` | registered only when enabled and supported; failure is logged, not thrown |
| Operator messages | `src/api/problemMessages.test.ts` | known codes map to what-and-what-to-do text; a gateway HTML `404` is a setup problem and a `5xx` "not answering"; an unknown code falls back to the service's own title; a queued action says it need not be repeated |
| Scan input | `src/components/ScanInput.test.tsx`, `src/lib/scan.test.ts` | focus on mount and when dropped on nothing, never stolen from another field; Enter-terminated scans; bounced trigger is one scan; control characters stripped; "Type instead" fallback |
| Station | `StationScreen.test.tsx`, `TaskScreen.test.tsx` | register, check-in by badge scan, claim, check-out; `no-claimable-task`, `station-not-found`, `station-occupied`, `station-not-occupied` copy; lease countdown and half-life renewal with its own key (fake timers); `task-not-claimed` drops the task; `task-already-completed` is success; completion saved offline and replayed with the same key, also after a reload |
| Pick and case break | `PickScan.test.tsx`, `confirmPlan.test.ts` | each pick scan posts `{stationId, gtin, count: 1}` with its own key; GS1-128 case label sends only the GTIN-14; `task-not-owner` drops the task; offline and reload replay with the saved key; `case-breaks` screen, `case-break-unavailable` retried; completion plans for PICK, RELOCATE, REPLENISH and "not finished in this release" for PACK, SLAM, REBIN, DISPATCH, ARRIVAL |
| Receiving | `ReceivingScreen.test.tsx`, `gs1.test.ts`, `barcode.test.ts` | open receipts list; SSCC, case and each scans with their own keys; cases are never multiplied on the device; scans refused before any request; mixed-carton audit; refused scan versus finding; `CartonOverLimit` and `UnlabelledCarton` (label fetched and printed); offline scan replay |
| Yard | `yardManagement.test.ts`, `yardScan.test.ts`, `checkInRules.test.ts`, `GateScreen.test.tsx`, `HostlerScreen.test.tsx`, `DockScreen.test.tsx` | every yard command: same-origin path, key, documented body, same key on a second tap and across a reload; check-in trailer rules (one with an appointment, one or more without, none for bobtail/pickup); GS1 barcodes refused as yard labels; `REJECTED` visit shown as turned away; every problem slug of the yard calls has operator copy (`SLUGS`), and `carrier-suspended` reads as a recorded turn-away with no retry advice; check-out ticks, drop vs live vs pickup; claim, deviation needs a reason, `location-occupied`, `not-lease-holder`, reload adopts/drops the held move, lease run-out; door-work steps and load state; visiting-driver move completed with no `hostlerRef`; lists follow `nextCursor` |
| Equipment | `equipmentManagement.test.ts`, `equipmentMessages.test.ts`, `unitScan.test.ts`, `EquipmentCard.test.tsx`, `InspectionScreen.test.tsx`, `equipmentSettled.test.ts` | every equipment command: same-origin path, key, documented body; sign-on and the pre-use check are never queued and mint a fresh random key each time (offline gives `unsent`); sign-off and the defect report keep their key across a second tap and across a reload, in order behind the check-out; nobody signed on means zero requests to equipment-management; each unit status, an unknown out-of-service reason, `inspection-required` opening the checklist, a lost sign-on answer reconciled before another is sent, a stale checklist reloaded, a failed check; `equipment-required` words and its single re-ask with a new key; a task released because the unit left service explained from the ended session; every problem slug of the calls has operator copy (`SLUGS`) |
| Seal strength at check-in | `checkInRules.test.ts`, `yardManagement.test.ts`, `GateScreen.test.tsx` | `trailers[].sealClass` is `I`, `S` or `H` next to a seal number; the property is absent (no `""`, no `null`) when not stated and when there is no seal; a value outside the enum is refused on the device; the choice shows only with a seal number, in words, and goes when the number is cleared; a queued check-in with and without the field is stored whole and replays the same body with the same key after a reload; an entry stored by a build that did not know the field loads untouched (store string unchanged) and replays with its original key; `seal-class-too-low` keeps the form, and the corrected request carries the class under a new key; `invalid-seal-class` has copy |
| Turned away by the service | `GateScreen.test.tsx`, `yardManagement.test.ts` | after `409 carrier-suspended` on the truck in the form: the form and its button are gone, the message has no Dismiss, the card survives a look at Reject, exactly one `POST /visits` was sent, and **Start the next truck** opens an empty form; the same when the 409 arrives on a replay and that truck is still in the form; a replay for an **earlier** truck is announced by plate and the truck being typed keeps every field and is sent once; a reload (empty form) and the same plate at another site do not take the form; two saved check-ins turned away one after another are both named; the outbox is empty and nothing is sent again on later flushes; any other refusal keeps the form |
| Who shows a replayed answer | `src/lib/settledHandled.test.ts`, `src/app/SettledNotices.test.tsx` | runner: a listener that returns `true` silences the fallback, none does and the fallback hears it once, an awaited answer goes to the caller only; app: a yard check-in turned away while the operator is on the station screen (seeded and after walking there) or on the hostler screen is one global notice in the yard's words naming the truck, never "Try again", and stays across screens until dismissed; with the gate in view the card only; a receiving scan refused with another receipt open or on another screen is one global notice in receiving's words naming the receipt; with its own receipt open the screen only; a fulfillment command is answered by the station flow as before; off-screen check-in directions, `REJECTED` visit, scan finding and claim are said, plain confirmations are not; two refusals are both kept |
| Short picks and counts | `ShortPick.test.tsx`, `shortRules.test.ts`, `CountScreen.test.tsx`, `countSettled.test.ts`, `shortAndCount.a11y.test.tsx` | reason and quantity required; bin and SKU asked for by the service; blind count, 0 accepted, not sent offline, lost answer replayed with the same key |
| Stub API | `src/test/stubApi.test.ts` | spawns `scripts/stub-api.mjs` and drives every yard endpoint and the equipment-management ones (sign-on, pre-use check, sign-off, defect report, `equipment-required` on a claim and the released task) over HTTP: shapes against the OpenAPI's required properties, problem slugs, idempotent replay, paging, lease sweep; the site policy's `minimumSealClass` (`seal-class-too-low` for a lower class or none, a sufficient class admitted, no seal not judged, nothing persisted on a refusal), `invalid-seal-class`, a class with no seal number; `suspendedCarrierAction` `NONE` / `FLAG` / `REJECT` (one `REJECTED` visit with reason `CARRIER_SUSPENDED` and no trailer per request, then the 409; the carrier rule before the seal rule) |

## Test approach

- **Fetch stub, not msw.** `src/test/fetchStub.ts` is a routed `fetch`
  stand-in; an unmatched request throws `fetchStub: unhandled <METHOD> <url>`,
  so a new endpoint cannot sneak in unstubbed. Fixtures are shaped from the
  OpenAPI examples of the owning services.
- **Per screen: a happy path and a problem+JSON path**, plus the offline and
  reload cases for commands.
- `src/test/renderApp.tsx` builds a fresh services set (store, outbox,
  runner) per test; reusing the store simulates a page reload.
- Lease tests use fake timers.
- The service worker is tested by evaluating `public/sw.js` in a sandbox.

## Accessibility (axe + the floor rules)

`src/a11y/*.a11y.test.tsx` renders every screen in each state an operator can reach and runs `expectFloorAccessible` on it
(`src/test/a11y.ts`). The states: station (not registered, badge scan, checked in, register-again open, refusal, nothing
waiting, unreachable), task (none, PICK before and after the right scan, wrong scan, expired lease, RELOCATE, REPLENISH with
its refusal, BREAK_CASE, PACK, completion saved offline), the chrome (offline, saved and stuck actions, sending, not
found), receiving (list, empty, error, scan, cases and items modes, audit panel, refused scan, label with its barcode,
closing and closed, unknown receipt) and the yard (gate check-in form, result, refusal, turned away, reject, check-out,
hostler idle / claimed / other place / run-out lease, dock lists, hold, arrivals, errors). Three oracles per state:

1. **axe-core** over the WCAG 2.x A/AA and best-practice rule tags, with `color-contrast` and `region` off: jsdom has no
   layout, so contrast is pinned where it is decidable, on the kit's design tokens (`src/tokens/tokens.test.ts` in
   `warehouse-ui-kit`), and `region` is a page rule. The oracle is checked against known-bad fragments
   (`oracle.a11y.test.tsx`).
2. **Every interactive element has an accessible name** (`unnamedInteractive`): each `a[href]`, `button`, `input`,
   `select`, `textarea`, `summary`, `[role=button]`... shown on the screen must pass one of axe's naming rules, and an
   element no naming rule judged is itself a failure (a control the test cannot vouch for). Closed `<details>`, `hidden`
   and `display:none` content is not on the screen and not counted.
3. **Touch targets of at least 44px** (`smallTouchTargets`, `MIN_TOUCH_PX`): `floor.css` and the kit's `ui-kit.css` are
   loaded into jsdom, the size is the computed `min-height` / `height` (`rem` and `var(--wh-...)` design tokens are
   resolved from the kit's tokens), and a control with no declared height fails, because a size nobody states is not a
   size anyone can promise. A tick box or radio is judged through its `<label>`. The one exemption is the kit's "Skip to
   content" link (`a.wh-shell__skip`), off screen until a keyboard user focuses it. `floor.css` promises 56px (72px for
   the primary action); the test fails under 44px, so the headroom is not the test's business.

What it cannot see: real layout and rendered size (a control a parent clips or `transform`s smaller), colour contrast,
focus order on a device. Those stay with the browser flows by hand.

Found and fixed by this layer: the receipt links of `/receiving` (a bare `<a>`, text height), the "Take out ..." tick
boxes of the gate check-out and the spot/door radios of a move completion (13px browser defaults). They are now
`.floor-link` and `.floor-choice` in `floor.css`. When a new screen state needs a case, add it to the file of its slice;
never loosen an oracle to make a state pass.

## Built output: PWA contract and bundle budget

`npm run check:dist` (`scripts/check-pwa.mjs`, run in the `build` job after `npm run build` and by `make check`) judges
`dist/`, the artifact that ships, not the sources. The rules live in `scripts/lib/pwaContract.mjs` and are pinned by
`src/pwa/contract.test.ts`, which stamps a small `dist/` with the real `build/precacheManifest.ts` and breaks one rule at a
time:

- **Manifest**: `name`, `short_name` (at most 12 characters), `start_url` (absolute, inside `scope`), `display`
  (`standalone`, `fullscreen` or `minimal-ui`), `theme_color` and `background_color` (hex), and a 192x192 and a 512x512
  icon, each with a `maskable` purpose, existing in `dist/`, a real PNG of the size it claims.
- **`index.html`** links the manifest (a file that exists), carries a `theme-color` equal to the manifest's, a viewport,
  `<html lang>`, a title and `<div id="root">`.
- **Service worker precache list** is exactly the shell: every file of `dist/` but `sw.js` (so no hashed asset is
  missing, and everything `index.html` loads is in it), no entry that is not in `dist/` (a stale entry makes
  `cache.addAll` fail, and then no worker ever activates), no duplicate, no `/api/` path. `CACHE_VERSION` equals the
  content hash the plugin computes, so changed bytes cannot keep an old cache name. No placeholder is left unstamped.
- **Offline fallback**, by running the built `sw.js` against a fake Cache API filled from `dist/`: install caches the
  list; with the network down every navigation (`/`, `/task`, `/receiving/<id>`, `/yard/gate`) answers the cached
  `index.html` and a hashed asset comes from the cache; a second worker loaded with a poisoned list proves it still
  never touches a GET under `/api/`, a command (any non-GET) or a cross-origin request.
- **Budget** (`scripts/bundle-budget.json`, measured 2026-12-19, about 10-20% headroom): JavaScript gzip, the largest
  JavaScript file, CSS gzip, the whole shell gzip and raw, number of files, and no source maps. The worker downloads the
  whole shell on install, over warehouse Wi-Fi: raise a limit in the PR that grows the bundle and say why.

## API contract

`src/api/contract.test.ts` judges every request the client can send against the producers' `apis/openapi.yaml`
(`src/test/openapi.ts`): the route (method and path template, a literal segment winning over `{param}`), every query
parameter declared and inside its bounds (`limit` 1-500), the JSON body against the request schema (unknown fields are
refused where the spec closes the object, as inbound-receiving does), a body exactly when the operation has one, and every
required header with a value that fits its schema, namely the `Idempotency-Key` the runner really mints (1-128 printable
ASCII). It drives every command builder and variant (each claimable task type, each rejection reason and load state, pick
scans of one each and of twelve cases, completions with and without confirmation), every read (including the cursor of the
paged lists), the bodies the forms build (`buildCheckIn` over every purpose, trailer kind, load state and seal class;
`buildReject`; `buildScanRequest` per mode) and the value lists the client offers against the spec's enums (and that
`BREAK_CASE` is the one task type `AnyTaskType` does not list). For equipment-management it also checks that the unit
statuses, out-of-service reasons, answers and session end reasons the client has words for are exactly the spec's lists, that
every problem slug it has copy for is named by the spec, that the scan field accepts exactly the spec's unit-code pattern, and that
fulfillment-execution's spec names `equipment-required`.

Where the specs come from: `FLOOR_SPEC_DIR`, default the parent directory of this repo, laid out as
`<dir>/<service>/apis/openapi.yaml`. CI (`api-contract`) checks the four producers' `develop` (fulfillment-execution, inbound-receiving, yard-management, equipment-management) out beside this repo (inventory-storage's spec is not checked out there yet, so its count cases run only where the spec is present) and
sets `FLOOR_CONTRACT_REQUIRED=1`, so a missing spec is a failure there; anywhere else (`npm test`, the kit's `consumers`
job) the cases skip and `openapiOracle.test.ts` still proves the oracle can say no. Red means a producer changed what it
accepts or the client drifted: this client is the Conformist, so fix the client, or open the producer PR first.

This is the contract, not the behaviour: whether a service honours the key on a route is the service's (see `PBT.md`
Observation 1, kept as an `it.fails` pin; the spec says the key is required on every POST).

## Consumer contract with `warehouse-ui-kit`

This client depends on the kit through `file:../warehouse-ui-kit`. The kit's own `consumers` job builds the kit from a PR,
then type-checks, tests (`npx vitest run`, so every test above, including the accessibility cases that load the kit's CSS)
and builds this repo's `develop` against it. Nothing is duplicated here: a kit change that breaks a type, a screen or a
touch target of this client goes red in the kit's PR. The `lint`, `test`, `typecheck`, `build`, `a11y` and `api-contract`
jobs here build the kit's `develop` the same way.

## Mutation check of the new layers

Each layer was broken on purpose and went red; the break was reverted with `git checkout`.

- **Accessibility**: `.floor-btn` 56px -> 40px (16 of 20 station/task states fail), `.floor-input` -> 30px, the scan label
  unbound from its input, the offline banner's "Retry now" emptied, an unlabelled input added to the receipt list,
  `.floor-choice` -> 30px, and the three bugs above put back one by one (each fails exactly its screens). The oracle itself:
  `MIN_TOUCH_PX` 44 -> 30, the skip-link exemption widened to any link, closed `<details>` counted, the "not judged"
  branch removed, `rem` read as `px`, axe results dropped: each fails `oracle.a11y.test.tsx`.
- **Built output**: on the real build, the plugin leaving hashed assets out of the list (6 problems), icons losing
  `maskable`, a long `short_name`, a budget under the real size, the worker serving a listed `/api/` path, the offline
  fallback pointing at an uncached page, `index.html` losing its manifest link or disagreeing on `theme-color`, a source
  map emitted: `npm run check:dist` exits 1 each time with the rule named. StrykerJS over `scripts/lib/pwaContract.mjs`:
  94.18 (see `MUTATION.md`).
- **API contract**: the client's `check-ins` path misspelt, `closures`/`check-outs` misspelt, an extra field in the
  inbound-receiving scan body, `occupantId` or `siteId` dropped from a body, `taskType` renamed, the `Idempotency-Key`
  header dropped, a key longer than 128 characters, page sizes 501, an undeclared list filter, a rejection reason the
  spec does not have: each fails `contract.test.ts`. One mutant survives by design: an extra field in the
  fulfillment-execution `check-ins` body, because that schema is open (`PBT.md`, Observation 11).

## Make targets and npm scripts

| Command | What |
|---|---|
| `make check` | `lint typecheck test build check-dist docs`: what CI runs (also `check-all`) |
| `make check-fast` | `lint typecheck` only |
| `make lint` / `npm run lint` | `oxlint` |
| `make typecheck` / `npm run typecheck` | `tsc -b --noEmit` over the app, node and test projects |
| `make test` / `npm test` | `vitest run --coverage`, failing under the thresholds of `vitest.config.ts` |
| `npm run test:watch` | `vitest` in watch mode |
| `make a11y` / `npm run test:a11y` | the accessibility tests only (`src/a11y`) |
| `make contract` / `npm run test:contract` | the API contract; needs the three producers beside this repo or `FLOOR_SPEC_DIR=<dir>`, and sets `FLOOR_CONTRACT_REQUIRED=1` |
| `make build` / `npm run build` | `tsc -b && vite build` and the precache stamp |
| `make check-dist` / `npm run check:dist` | the built-output contract and bundle budget over `dist/` (run `make build` first) |
| `make docs` | in `docs/`: `npm ci`, `npm run typecheck`, `npm run build` |
| `make e2e` | `npm run e2e:station`, `npm run e2e:receiving`, then `npm run e2e:yard` |
| `make stub-api` / `npm run stub-api` | the in-memory API on `:8787` |
| `make image` | `docker build --build-context uikit=../warehouse-ui-kit ...` |

## Running a single test

```bash
npx vitest run src/lib/lib.test.ts
npx vitest run -t "reuses the SAME key"
npx vitest run src/features/task
```

## Browser flows against the stub

```bash
STUB_LEASE_MS=20000 npm run stub-api &                      # :8787
FLOOR_API_TARGET=http://localhost:8787 npm run dev &        # :5174
npm run e2e:station                                         # headless Chromium
npm run e2e:receiving                                       # carton, over-limit, unlabelled, lost answer
npm run e2e:equipment                                       # needs the stub started with STUB_LEASE_MS=20000: sign on, claim refused for equipment (and the one re-ask), pre-use checklist,
                                                            # a released task explained, a lost defect answer replayed with the same key, sign-off before check-out
npm run e2e:yard                                            # gate check-in (lost answer, same key), dock door work, check-out, hostler with a reason, reject,
                                                            # minimum seal strength (refused, then admitted with the class), suspended carrier (turned away once, online and on a replay)
                                                            # an earlier truck's replayed turn-away leaves the typed truck alone; a replay answered on another screen is said there once
E2E_MODE=real npm run e2e:station                           # against Kong (needs the cluster); never completes real work
```

Each script prints one `PASS`/`FAIL` line per verified behaviour, exits
non-zero on the first failure and saves screenshots under `e2e-shots/`
(`E2E_SHOTS`). Variables are in [Configuration](/docs/operations/configuration).

The stub enforces `Idempotency-Key` on every `POST` and replays the stored
answer for a repeated key (stricter than the real fulfillment-execution, which
does so on `POST /tasks` only), and can apply a command and then cut the
connection (`POST /__stub/drop-next-response`) to prove the client reuses its
key. It does not implement the pick-scan and `case-breaks` endpoints; those are
covered by the unit and screen tests only.

The yard stub starts like a site that set no gate rule. Two levers of the site
yard policy (yard-management ADR 0012 and 0016) are switched by hand, and
`POST /__stub/reset` puts them back:

```bash
# a minimum seal strength, and suspended carriers turned away
curl -X POST localhost:8787/__stub/yard-policy -H 'Content-Type: application/json' \
  -d '{"minimumSealClass":"S","suspendedCarrierAction":"REJECT"}'
```

- `minimumSealClass` (`null`, `I`, `S`, `H`): at the gate, a trailer with a seal
  number and a strength below it, or not stated, is `409 seal-class-too-low`;
  state **Security seal (S)** or stronger and it is admitted. A trailer with no
  seal is not judged.
- `suspendedCarrierAction` (`NONE`, `FLAG`, `REJECT`): the stub's carrier copy
  holds one suspended carrier, code **SUSP**. Under `REJECT`, a check-in with
  carrier code `SUSP` records a `REJECTED` visit (`CARRIER_SUSPENDED`, no
  trailer) and answers `409 carrier-suspended`; see it with
  `curl 'localhost:8787/api/yard-management/visits?siteId=WH1&state=REJECTED'`.
  `FLAG` admits the visit with `carrierFlag: SUSPENDED`.

`npm run e2e:yard` sets both, drives the two paths and sets them back.

## CI jobs (`.github/workflows/ci.yml`)

Like warehouse-console, CI checks out this repo and `IQVO/warehouse-ui-kit@develop`
as siblings and builds the kit before `npm ci`. Runs on push and pull request
to `develop` and `main`.

| Job | Runs |
|---|---|
| `lint` | Node 22; ui-kit `npm ci && npm run build`; `npm ci`; `npm run lint` |
| `file-length` | on a pull request into `develop`: `oxlint@1.90.0 -c .oxlintrc.file-length.json` over the `.ts`/`.tsx` files the PR adds or touches (300 code lines at most; tests, `docs/` and `*.d.ts` ignored), after a self-test of the gate |
| `guide-lint` | `python3 scripts/harness/guide_lint.py`, `repo_lint.py`, `test_hook.py`, `test_red_issue.py`, `test_repo_lint.py` |
| `test` | same setup as `lint`; `npm test` (with the coverage thresholds) |
| `typecheck` | same setup; `npm run typecheck` |
| `a11y` | same setup; `npm run test:a11y` |
| `api-contract` | same setup, plus `fulfillment-execution`, `inbound-receiving` and `yard-management` (`develop`, only `apis/`) checked out beside this repo; `npm run test:contract` with `FLOOR_CONTRACT_REQUIRED=1` |
| `prop-fuzz` | same setup; `npm run test:prop` at `FC_RUNS=2000` |
| `mutation-shard` x6, `mutation` | StrykerJS in six shards, then the total score against `thresholds.break` (`MUTATION.md`) |
| `build` | same setup; `npm run build`, then `npm run check:dist` |
| `docs` | Node 20, working directory `docs/`: `npm ci`, `npm run typecheck`, `npm run build` (cache `docs/package-lock.json`) |

Other workflows:

| Workflow | Runs |
|---|---|
| `codeql.yml` | CodeQL `javascript-typescript`, `security-extended`, on push, pull request and weekly (Monday 07:00 UTC) |
| `docs.yml` | builds the site on pull requests touching `docs/**` or `apis/**`; deploys to GitHub Pages on push to `main` |

The job names `lint`, `test`, `typecheck`, `build` and `docs` are the
branch-protection contract; do not rename them (`a11y`, `api-contract`, `prop-fuzz` and `mutation` are additional). The console's `trivy-fs-scan`,
Helm and publish jobs are not replicated: there is no chart and no registry
publish in this repo.

## Adding a test

- A new API error code: add copy to `BY_CODE` in `src/api/problemMessages.ts`
  (or `src/api/receivingMessages.ts`), a case in the matching test, and a row
  in [API contract](/docs/ecosystem/api-contract).
- A new command: build its `CommandSpec` in `src/api/*`, give it a `dedupeId`,
  and test happy path, problem path and offline replay with the shared
  `renderApp` helper.
- Never pass request-derived data to `console.*`; go through `log`
  (`src/lib/log.ts`).
