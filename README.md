# warehouse-floor-client

[![CI](https://github.com/IQVO/warehouse-floor-client/actions/workflows/ci.yml/badge.svg?branch=develop)](https://github.com/IQVO/warehouse-floor-client/actions/workflows/ci.yml?query=branch%3Adevelop) [![docs](https://img.shields.io/badge/docs-iqvo.github.io-blue)](https://iqvo.github.io/warehouse-floor-client/) [![license](https://img.shields.io/badge/license-MIT-blue)](https://github.com/IQVO/warehouse-floor-client/blob/develop/LICENSE)

Scan-first PWA for RF guns and station screens: the first-party client for the warehouse floor-execution APIs (claim, complete, pack, stow, shift clock).

Slices so far: **fulfillment-execution stations** (register, check in/out, claim the next task, scan to confirm, keep the lease alive, complete), **receiving** (inbound-receiving: scan cartons, cases and items against a receipt), the **yard** (yard-management): a gate clerk checks trucks in, rejects and checks them out, a hostler claims and completes yard moves, a dock operator runs door work and confirms visiting drivers, and **equipment** (equipment-management): an operator at an occupied station signs on to a truck, cart or other unit by scanning its label, answers its pre-use checklist, reports a defect, and signs off at check-out. A picker can report a **short pick**, and a **counts** screen records the cycle count of the bins inventory-storage asks to have counted (see [Short picks and counts](docs/docs/overview/count-flow.md)). Equipment is optional and the client holds no configuration for it; a claim refused because the next task needs equipment says what to do. Kong does not route `/api/equipment-management` yet (warehouse-infra owns that), so on a deployed build the card says equipment sign-on is not set up here; the stub serves it locally.

| | |
|---|---|
| Stack | React 19, Vite 8, TypeScript (strict), React Router 7, `@warehouse/ui-kit` |
| Lint / test | oxlint, vitest + Testing Library (jsdom) |
| Runtime | static files behind nginx (`Dockerfile`, `nginx.conf`) |
| Docs | [iqvo.github.io/warehouse-floor-client](https://iqvo.github.io/warehouse-floor-client/) (sources in [`docs/`](docs/docs/overview/introduction.md)) |

## Disclaimer

This project is a domain-driven design study. It is not associated with,
endorsed by or affiliated with any company, and it uses no company's code,
data, logos or trademarks. All names, figures and examples are illustrative
or synthetic.

## Run it

The ui-kit is a sibling checkout, exactly as for `warehouse-console`:

```bash
cd ..                                   # the directory that holds warehouse-ui-kit
(cd warehouse-ui-kit && npm ci && npm run build)
cd warehouse-floor-client
npm ci
npm run dev                             # http://localhost:5174, /api proxied to Kong
```

| Command | What |
|---|---|
| `make check` | lint, typecheck, test, build, check-dist, docs: what CI runs |
| `make a11y`, `make contract`, `make check-dist` | accessibility over every screen state; requests vs the producers' OpenAPI (fulfillment-execution, inbound-receiving, yard-management and equipment-management, checked out beside this repo or in `FLOOR_SPEC_DIR`); the built `dist/` (manifest, precache list, offline fallback, bundle budget). See [Testing](docs/docs/development/testing.md) |
| `npm run dev` | dev server on :5174. `/api` is proxied to `FLOOR_API_TARGET` (default `http://localhost:8000`, Kong's host port in the k3s cluster) |
| `npm run stub-api` | in-memory fulfillment-execution, inbound-receiving, yard-management and equipment-management (site `WH1`) on :8787, shaped from the OpenAPI examples. Use with `FLOOR_API_TARGET=http://localhost:8787 npm run dev` |
| `npm run e2e:station` | drives the station flow in headless Chromium (needs the dev server + stub, or `E2E_MODE=real`) |
| `npm run e2e:receiving`, `npm run e2e:yard` | the receiving and yard flows in headless Chromium (dev server + stub) |
| `npm run e2e:count` | the short pick report (refused without bin and SKU, then sent) and one blind count, against the stub only |
| `npm run e2e:equipment` | the equipment flow: sign on, the claim refused for equipment, the pre-use checklist, a released task, a defect answer lost and replayed, sign-off before check-out. Needs the stub started with `STUB_LEASE_MS=20000`; there is no `E2E_MODE=real` until Kong routes the service |
| `make image` | `docker build --build-context uikit=../warehouse-ui-kit ...` |

Browsers only run service workers on `https` or `http://localhost`. On plain `http://<lan-host>` the app works but without the offline app shell (the offline outbox still works: it needs no service worker).

## Rules this repo lives by

These are the conventions; `CLAUDE.md` carries the short form for coding agents and `HARNESS.md` lists the sensors.

### 1. Kong only, same origin

The app talks to each owning context's REST **only** through Kong, at the page's own origin: `/api/<context>/...` (`/api/fulfillment-execution`, `/api/inbound-receiving`, `/api/yard-management`, ...). The Kong route for a new context comes from warehouse-infra; until it exists a deployed build answers the gateway's 404 and the screens say the service cannot be reached at this address. Relative paths, never an absolute URL, never a service host or port, no BFF, no runtime config file. In dev, Vite proxies `/api` (see `vite.config.ts`); in the cluster the edge must route `/api` to Kong at the same host that serves this app (`nginx.conf` answers `/api/` with a 404 problem+json so a mis-route is obvious, never an SPA-fallback `200`).

The fleet is unauthenticated by decision: no login, no tokens, no `Authorization` header.

### 2. Every command carries an `Idempotency-Key`

Every `POST`/`PUT` sends `Idempotency-Key`. The key identifies **one user action**, not one HTTP attempt:

- minted **once**, when the action is first submitted;
- written to the persisted outbox **before** the request is sent, so a reload cannot lose or replace it;
- **reused** on every retry: automatic replay, reconnect, reload, the operator tapping the button again (same action, same body);
- a different action, or the same action with a different body, gets a **new** key (the service answers `409 idempotency-key-reused` otherwise; a replay carries `Idempotency-Replayed: true`).
- a command queued by an older build is migrated to the new route names when the outbox is read, keeping its key (`src/lib/outboxMigration.ts`, ADR 0001).

All of it lives in `src/lib/commands.ts` + `src/lib/outbox.ts`. A screen never builds a `fetch` for a command; it calls the runner. Details and edge cases: [docs/docs/overview/offline-and-idempotency.md](docs/docs/overview/offline-and-idempotency.md).

### 3. Offline: banner + persisted outbox, shell-only service worker

When the network is down the app shows a persistent **offline banner**, queues commands in the **outbox** (localStorage), and replays them FIFO with their original keys on reconnect. The service worker (`public/sw.js`) precaches the **app shell only**: it never intercepts a non-GET request or anything under `/api/`, so no command or API response is ever served from cache. This is tested (`src/pwa/sw.test.ts`).

**Why a hand-written worker and no `vite-plugin-pwa`/Workbox:** the policy is five lines of "do not touch" plus a cache-first lookup for a fixed list of files. A plugin would add a runtime-config surface (and a build-time dependency tree) larger than the code it replaces, and its defaults (runtime caching, navigation fallbacks) are exactly what must not happen to `/api`. `build/precacheManifest.ts` (a ~40-line Vite plugin) stamps the hashed file list into `dist/sw.js`. **Runtime dependencies are identical to the console's** (`react`, `react-dom`, `react-router-dom`, `@warehouse/ui-kit`); dev dependencies are the console's minus Module Federation and msw (tests use a plain fetch stub).

### 3b. Lease handling

Claims are leased (5 minutes by default). The task screen shows a visible countdown and calls `lease-renewals` automatically at half-life. Renewals are fire-and-forget: never queued (a renewal replayed an hour later is noise), each with its own key.

### 4. Scan first

Barcodes enter through one component, `src/components/ScanInput.tsx`: a focus-locked input that captures keyboard-wedge input terminated by Enter, with a "Type instead" manual-entry fallback and an on-screen Enter. Controls are at least 56px tall (primary actions 72px). Do not add ad-hoc `<input>`s for scanned values.

Yard locations (spots, doors) and trailer unit numbers are scanned through `readYardCode` (`src/features/yard/yardScan.ts`), which runs `parseScan` first: a GS1 product or carton barcode is refused as "not a spot or door label"; anything not GS1 (a facility-layout `locationCode` such as `WH1-DOCK-IN-01`, a painted unit number) is used as scanned. A yard label that is only digits and is a valid GTIN or SSCC cannot be scanned as one.

### 5. Errors are for operators

A Problem+JSON response is turned into **what happened + what to do** in plain words (`src/api/problemMessages.ts`). Never render raw JSON, the HTTP status, or the service's `detail` string. Add the new error code to the table in [docs/docs/ecosystem/api-contract.md](docs/docs/ecosystem/api-contract.md) and to the test when the service gains one.

### 6. Logging

Never pass request-derived values (scanned codes, ids, paths, problem fields) to `console.*` directly. Use `log` from `src/lib/log.ts`: it flattens CR/LF and other control characters (log-injection) and truncates.

### 7. Git and CI

GitFlow: feature branch, one PR into `develop`, never push `develop` or `main`. CI job names `lint`, `test`, `typecheck`, `build`, `docs` (+ CodeQL) mirror `warehouse-console` and are what branch protection should require; do not rename them. The `docs` job builds the Docusaurus site in `docs/` (`npm ci`, `npm run typecheck`, `npm run build`, the same pattern as the console): see [docs/docs/overview/quickstart.md](docs/docs/overview/quickstart.md).

## Layout

```
src/lib/        command runner, outbox, connectivity, scan, problem, log   (no React)
src/api/        fulfillment-execution, inbound-receiving, yard-management and equipment-management clients + operator-facing error text
src/app/        services context, layout, router link
src/components/ ScanInput, OfflineBanner, NoticeBar, LeaseCountdown
src/features/   station/ (register, check-in/out, claim), task/ (confirm, renew, complete), receiving/ (dock scans), yard/ (gate, hostler, dock), equipment/ (sign-on card, pre-use checklist)
src/pwa/        service-worker registration
public/         manifest, icons, sw.js (hand-written)
build/          Vite plugin that stamps the precache list
scripts/        stub API, browser flows
docs/           Docusaurus site: overview, operations, development, ecosystem
```

## Not here yet

Pack / SLAM / seal-package / rebin, stow / cycle-count / transfer-receipt, and the workforce-management shift clock are later PRs.

## Documentation

The documentation site is published at <https://iqvo.github.io/warehouse-floor-client/>
(Docusaurus, sources in [`docs/`](docs/); `make docs` builds it). Decisions are the rules
above and the ADRs in [`docs/docs/adr/`](docs/docs/adr/) (0001 the fleet REST guideline, 0002
equipment sign-on).

| Section | Page | What it answers |
|---|---|---|
| Overview | [Introduction](docs/docs/overview/introduction.md) | what the app does and does not own |
| Overview | [Architecture](docs/docs/overview/architecture.md) | containers, layers, routes, data stores, build |
| Overview | [Quickstart](docs/docs/overview/quickstart.md) | prerequisites, commands, running against the stub or Kong |
| Overview | [Offline and idempotency](docs/docs/overview/offline-and-idempotency.md) | the key rule, the outbox, the service worker |
| Overview | [Station flow](docs/docs/overview/station-flow.md) | register, check in, claim, pick scans, lease, complete |
| Overview | [Receiving flow](docs/docs/overview/receiving-flow.md) | receipts, scans, findings, label print |
| Overview | [Yard flow](docs/docs/overview/yard-flow.md) | gate check-in/out/reject, hostler claim and complete, dock door work, trailer rules, keys, error copy |
| Overview | [Equipment flow](docs/docs/overview/equipment-flow.md) | sign-on card, pre-use checklist, defect report, sign-off at check-out, what a refused claim says |
| Operations | [Configuration](docs/docs/operations/configuration.md) | env vars (none at build time), `FLOOR_API_TARGET`, nginx, constants, storage keys |
| Operations | [Runbook](docs/docs/operations/runbook.md) | image, edge requirements, releases, offline behaviour |
| Operations | [Troubleshooting](docs/docs/operations/troubleshooting.md) | symptom, cause, check, fix |
| Development | [Testing](docs/docs/development/testing.md) | test layers, make targets, CI jobs |
| Ecosystem | [Integration](docs/docs/ecosystem/integration.md) | every upstream, failure behaviour, absent edges |
| Ecosystem | [API contract](docs/docs/ecosystem/api-contract.md) | endpoints used, error codes and operator text |

## Local development / quality gate

See `Makefile` targets (`make check`) and the lefthook hooks (pre-commit
fmt/lint, pre-push checks) — same harness as the fleet's Go services.

## License

MIT — see [LICENSE](LICENSE).
