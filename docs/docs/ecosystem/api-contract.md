---
id: api-contract
title: API contract
sidebar_label: API contract
---

# API contract (fulfillment-execution)

Source of truth: `apis/openapi.yaml` in IQVO/fulfillment-execution (read from `origin/develop`). All paths are under `/api/fulfillment-execution` at this app's own origin (Kong). The client code is `src/api/fulfillmentExecution.ts`; the wider picture of every edge is on [Integration](./integration.md).

## Endpoints used

| Action | Request | Success | Notes |
|---|---|---|---|
| Register | `POST /stations` `{stationId, capabilities[], locationCode?}` | `201` `Station` | upsert by `stationId` |
| Check in | `POST /stations/{id}/check-ins` `{occupantId}` | `200` `Station` | |
| Check out | `POST /stations/{id}/check-outs` (no body) | `200` `Station` | |
| Claim next | `POST /stations/{id}/task-claims` `{taskType}` | `200` `Task` (CLAIMED, `leaseStationId`, `leaseExpiry`) | `AnyTaskType`: PICK, PACK, SLAM, REBIN, DISPATCH, ARRIVAL, RELOCATE, REPLENISH. The client offers PICK, RELOCATE, REPLENISH |
| Renew lease | `POST /tasks/{id}/lease-renewals` `{stationId}` | `204` | never queued |
| Pick scan | `POST /tasks/{id}/scans` `{stationId, gtin, count}` | `200` `PickScanResult` `{scannedGtin, sku, level, addedEaches, pickedEaches, plannedEaches}` | `gtin` is the 14-digit form; `count` is packs scanned (the client sends 1 per physical scan; the server multiplies a case) |
| Short pick | `POST /tasks/{id}/pick-shortages` `{stationId, reason, pickedQuantity, binId?, sku?}` | `204` | PICK only; ends the task as `SHORTED`; persisted |
| Break case | `POST /tasks/{id}/case-breaks` `{stationId}` | `204` | the `BREAK_CASE` task type, which `AnyTaskType` does not list yet |
| Complete | `POST /tasks/{id}/completions` `{stationId, quantity?, fromBin?, toBin?}` | `204` | quantity/bins for RELOCATE and REPLENISH only |

`Station` is `{id, capabilities[], occupied, locationCode?}`. Every command also sends `Idempotency-Key`.

## Errors

Every error is `application/problem+json` with `type` (`https://errors.fulfillment-execution.warehouse-systems.dev/<code>`), `title`, `status`, `detail`, optional `instance`. The client keys on `<code>`. It never shows `detail` or raw JSON.

| Code | Status | Where | The operator sees (what / what to do) |
|---|---|---|---|
| `station-not-found` | 404 | claim, check-in/out | This station is not registered with the system. / Register the station again, then retry. |
| `no-claimable-task` | 409 | claim | No work is waiting for this station right now. / Nothing is wrong. Wait a moment and ask again. |
| `station-occupied` | 409 | check-in | Someone is already checked in at this station. / Ask them to check out, or use another station. |
| `station-not-occupied` | 409 | check-out | Nobody is checked in at this station. / Check in first. (the screen resyncs) |
| `task-not-found` | 404 | renew, complete | The system does not know this task any more. / Pull the next task. |
| `task-not-claimed` | 409 | renew, complete | You no longer hold this task... / Pull the next task. (task dropped) |
| `task-not-owner` | 409 | renew, complete | Another station now holds this task. / Pull the next task. (task dropped) |
| `task-already-completed` | 409 | complete | This task was already completed. / Pull the next task. (treated as done) |
| `invalid-request` | 400 | any | The system could not accept that... / Check what you scanned or typed and try again. |
| `idempotency-key-required` / `-invalid` / `-reused` | 400 / 400 / 409 | any | The request could not be matched to your last action. / Reload and try again. |
| `station-location-not-workcenter` | 422 | register | That location is not a work center. / Scan a work-center location label, or leave it empty. |
| `relocation-confirmation-required` | 422 | complete | A move is finished with the counted quantity and the bin scans. / ... |
| `invalid-relocation-confirmation` | 422 | complete | The bins you scanned do not fit the planned move. / Rescan the bins shown on the task. |
| `not-relocation-task` | 422 | complete | (client bug) quantity/bins sent for another task type. / Call your lead. |
| `replenishment-confirmation-required` | 422 | complete | A replenishment is finished with the quantity you counted. / ... |
| `invalid-replenishment-confirmation` | 422 | complete | The quantity or a scanned bin does not fit the replenishment. / ... |
| `unknown-gtin` | 4xx | pick scan | The system does not know that barcode. / Check you scanned the item or case for this pick, then scan it again. |
| `invalid-scanned-gtin` | 4xx | pick scan | That barcode is not a valid product code. / Scan it again or use Type instead. Nothing was counted. |
| `scan-sku-mismatch` | 4xx | pick scan | That is not the item for this pick. / Put it back and scan the item or case this pick asks for. |
| `scan-level-mismatch` | 4xx | pick scan | A case where items are picked, or the reverse. / Scan the unit this pick asks for. |
| `pick-over-quantity` | 4xx | pick scan | That scan would pick more than the task asks. Not counted. / Put the extra back; if complete, scan the order label and complete. |
| `no-pick-plan` | 4xx | pick scan | This task has no pick quantity to scan against. / Scan the order label and complete the task, or ask your lead. |
| `case-break-rejected` | 4xx | break case | The storage system refused to break this case. / Check the case is sealed and in its bin, then try again. |
| `not-case-break-task` | 4xx | break case | This task is not a case-break task. / Pull the next task; call your lead if it repeats. |
| `case-break-completion-required` | 4xx | complete | A case-break task is finished with Break case, not Complete. / Use Break case. |
| `case-break-unavailable` | 503 | break case | The storage system could not be reached. Nothing changed. / Try again; the task is still yours. (retried, not shown as a failure unless it stays) |
| `internal-error` | 500 | any | The server hit an unexpected error. / Try again in a moment. |
| anything else, `about:blank` | any | any | gateway 404/405: "cannot be reached at this address" (setup problem); 5xx: "not answering properly"; unknown code: the service's own `title` plus "call your lead" |

The exact text lives in `src/api/problemMessages.ts` and is covered by `src/api/problemMessages.test.ts`. `429/502/503/504` are not shown as errors: they are retried (see [offline and idempotency](/docs/overview/offline-and-idempotency)).

## Cluster routing (not wired by this repo)

In the k3s cluster Kong listens on `http://localhost:8000` and the web gateway on `http://localhost:80` serves HTML only (it has no `/api` route, and answers any unknown path with the console's `index.html`). So `FLOOR_API_TARGET` defaults to Kong at `:8000` in dev. Serving this app in the cluster needs the edge to route `/api/*` to Kong on the same host; that infra change belongs to warehouse-infra and is not part of this repo.

## API contract (inbound-receiving)

Source of truth: `apis/openapi.yaml` in IQVO/inbound-receiving (`origin/develop`). All paths are under `/api/inbound-receiving`. Flow, copy per finding and retry rules: [Receiving flow](/docs/overview/receiving-flow).

| Action | Request | Success | Notes |
|---|---|---|---|
| List open receipts | `GET /receipts?state=Open&limit=50` | `200` `{items: Receipt[], nextCursor?}` | the client follows `nextCursor` (`cursor` query parameter) until absent, up to 20 pages |
| Get a receipt | `GET /receipts/{receiptId}` | `200` `Receipt` | |
| Receive by scan | `POST /receipts/{receiptId}/scans` `{kind, id, qty?, lot?, expiry?, countedContents?}` | `201` accepted / `200` refused with findings, both `ScanResult` | `Idempotency-Key` required. `qty` = cases for `CASE_GTIN`, eaches for `EACH_GTIN`. Fields exactly as `ReceiveScanRequest` (the raw-`scan` form is not used) |
| Close | `POST /receipts/{receiptId}/closures` (no body) | `200` `Receipt` (Closed, with Short/Over/Damaged) | key optional in the spec, sent anyway |
| Carton label data | `GET /receipts/{receiptId}/cartons/{lpn}/label` | `200` `{lpn, symbology:"CODE128", humanReadable, sku?, units, receivedAt}` | `404 carton-not-found` |

Errors are `application/problem+json`, `type` = `https://errors.inbound-receiving.warehouse-systems.dev/<slug>`; the client keys on `<slug>` and never shows `detail`. Copy for the slugs a dock operator can meet is in `src/api/receivingMessages.ts` (`receipt-not-found`, `invalid-receipt-id`, `receipt-closed`, `scan-kind-mismatch`, `invalid-sscc`, `invalid-gtin`, `unsupported-gtin`, `unsupported-pack-level`, `invalid-scan(-kind)`, `invalid-cases`, `invalid-quantity`, `invalid-counted-contents`, `counted-contents-not-mixed`, `counted-sku-unknown`, `carton-not-found`, `version-mismatch`, `concurrent-modification`, `dependency-unavailable`, `malformed-request`); idempotency, 5xx and gateway answers fall back to the shared table above. `429/502/503/504` are retried, not shown.

Idempotency: inbound-receiving **does** de-duplicate `POST /scans` by `Idempotency-Key` (per its OpenAPI); see [Receiving flow](/docs/overview/receiving-flow#commands-keys-and-retries). Spec observation: its example SSCC has an invalid check digit.

## API contract (yard-management)

Source of truth: `apis/openapi.yaml` in IQVO/yard-management (its `servers` list Kong at `/api/yard-management`). All paths are under `/api/yard-management`. Flow, trailer rules, keys and the full slug list: [Yard flow](/docs/overview/yard-flow).

| Action | Request | Success | Notes |
|---|---|---|---|
| Check in a visit | `POST /visits` `CheckInVisitRequest` `{siteId, carrier, carrierScac?, tractorPlate, driverRef?, purpose, appointmentId?, trailers[]{unitNumber, kind, loadState, sealNumber?, sealClass?}}` | `201` `CheckIn {visit, trailers[], moves[]}` | `Idempotency-Key` required. `trailers[].sealClass` is `I`, `S` or `H` (ISO 17712: indicative, security, high security), optional and only with a `sealNumber`; the client sends it when the clerk states the seal strength and leaves the property out otherwise (never `""`). `409 seal-class-too-low` when the site yard policy sets `minimumSealClass` and the seal is of a lower class or has none; `422 invalid-seal-class` for a class outside the three. The client sends no `unitNumberScheme`, `hazmatClass`, `unNumber` or `requiresTemperatureControl`. A seal mismatch under policy REJECT answers `201` with a `REJECTED` visit and no trailers/moves. A suspended carrier under policy REJECT answers `409 carrier-suspended` AFTER recording the `REJECTED` visit: the truck is turned away, the screen ends it (no form left to send) and the client never retries or suggests a retry. Also `409 placement-rule-violated`, `422 invalid-unit-number` |
| Reject at the gate | `POST /visit-rejections` `{siteId, carrier, carrierScac?, tractorPlate, appointmentId?, reason}` | `201` `Visit` | `reason` is one of `APPOINTMENT_REQUIRED`, `UNKNOWN_APPOINTMENT`, `SEAL_MISMATCH`, `TRAILER_ALREADY_ON_SITE`, `SITE_REQUEST`. `Visit.rejectionReason` can also read `CARRIER_SUSPENDED` (set by the service, never sent); the client types that field as an open string and shows an unknown value as "reason `<CODE>`" |
| Check out | `POST /visits/{visitId}/check-outs` `{trailersOut:[{trailerId}]}` | `200` `Visit` | `409 trailer-not-released`, `409 seal-required`, `409 illegal-transition`, `409 trailer-still-secured`, `409 inspection-required` / `inspection-failed` |
| List visits | `GET /visits?siteId&state&tractorPlate&limit=500&cursor` | `200` `{items, nextCursor?}` | followed to the end, up to 10 pages |
| List trailers | `GET /trailers?siteId&state&unitNumber&locationCode&limit=500&cursor` | `200` `{items, nextCursor?}` | default: not `DEPARTED` |
| Get a trailer | `GET /trailers/{trailerId}` | `200` `Trailer` | shows the unit number of a claimed move |
| List moves | `GET /moves?siteId&state&trailerId&limit=500&cursor` | `200` `{items, nextCursor?}` | no `hostlerRef` filter: the client filters |
| Claim next move | `POST /moves/claims` `{siteId, hostlerRef}` | `201` `Move` (CLAIMED, `leaseExpiresAt`) | `404 no-claimable-move`, `409 hostler-busy` |
| Complete a move | `POST /moves/{moveId}/completions` `{hostlerRef?, actualLocation?{kind, code}, deviationNote?}` | `200` `Move` | `hostlerRef` for a HOSTLER move only; `422 unexplained-destination`, `409 location-occupied`, `409 not-lease-holder`, `409 placement-rule-violated` |
| Start door work | `POST /trailers/{trailerId}/door-work-starts` (no body) | `200` `Trailer` | `409 trailer-on-hold`, `409 illegal-transition`, `409 trailer-not-secured`, `409 inspection-required` / `inspection-failed` |
| Complete door work | `POST /trailers/{trailerId}/door-work-completions` `{loadState?}` | `200` `Trailer` | |

Errors are `application/problem+json`, `type` = `https://errors.yard-management.warehouse-systems.dev/<slug>`; operator copy is in `src/api/yardMessages.ts` and a test checks every slug above has some (`SLUGS` in `src/api/yardManagement.test.ts`: a slug the service adds to one of these calls goes into that list first). The wording of the newer slugs and the ones left on the fallback: [Yard flow, Errors](/docs/overview/yard-flow#errors).

## API contract (equipment-management)

Source of truth: `apis/openapi.yaml` in IQVO/equipment-management (`origin/develop`). All paths are under `/api/equipment-management`; member names are the producer's own (snake_case). Flow, keys and words: [Equipment flow](/docs/overview/equipment-flow). **Kong does not route this path yet**: until warehouse-infra registers it a deployed build gets the gateway's 404 and the screens say equipment sign-on is not set up here.

| Action | Request | Success | Notes |
|---|---|---|---|
| Read a unit | `GET /sites/{site}/equipment-units/{code}` | `200` `EquipmentUnit {unit_id, site, unit_code, type_code, status, out_of_service?{reason, since}, inspection_valid_until?, version}` | `status` is `AVAILABLE`, `AWAITING_INSPECTION`, `IN_USE`, `CHARGING` or `OUT_OF_SERVICE`; `404 not-found` |
| List the units of a site | `GET /sites/{site}/equipment-units?status&limit=500&cursor` | `200` `{items, nextCursor?}` | read only when the operator opens the list; once for `AVAILABLE`, once for `AWAITING_INSPECTION` |
| List the types | `GET /equipment-types?limit=500&cursor` | `200` `{items, nextCursor?}` | the type's `name` is what the card and the list show |
| Read a type | `GET /equipment-types/{code}` | `200` `EquipmentType` | `requires_pre_use_check`, `checklist_template_id`, `checklist_template_version` say which checklist the unit needs |
| Read a checklist version | `GET /equipment-checklist-templates/{template_id}/versions/{version}` | `200` `{template_id, version, title, items[]{item_code, text, required, allow_not_applicable}}` | a published version never changes |
| Sign on | `POST /sites/{site}/equipment-units/{code}/sessions` `{associate_id, station_id?}` | `201` `Session` (or `200`: this associate was signed on to this unit already) | online only, random key per submission. `409 unit-out-of-service`, `unit-in-use`, `unit-not-available`, `inspection-required`, `associate-already-signed-on`, `licence-missing`, `licence-expired`, `licence-not-yet-valid` (all retryable: nothing is stored under the key) |
| Pre-use check | `POST /sites/{site}/equipment-units/{code}/inspections` `{associate_id, template_version, answers}` | `201` `{result: PASS or FAIL, failed_item_codes[], unit_status, valid_until?}` | `answers` maps each `item_code` to `OK`, `DEFECT` or `NOT_APPLICABLE`; online only. A FAIL is a successful record and the unit is out of service. `409 template-version-stale`, `422 required-item-unanswered`, `unknown-item`, `not-applicable-not-allowed`, `invalid-answer` |
| Sign off | `POST /equipment-sessions/{id}/sign-offs` (no body: the reason defaults to `OPERATOR`) | `200` `Session` (ended) | saved on the device. An ended session is answered `200` as stored, never `409`; `404 not-found` for an unknown id |
| Report a defect | `POST /sites/{site}/equipment-units/{code}/defect-reports` (no body) | `200` `EquipmentUnit` (out of service, reason `DEFECT_REPORTED`) | saved on the device; ends the session. `409 illegal-transition` when the unit is not in use |
| Read a session | `GET /equipment-sessions/{id}` | `200` `Session` | `status` `ACTIVE` or `ENDED`, `ended_reason` `OPERATOR`, `SUPERVISOR`, `SESSION_EXPIRED`, `LICENCE_REVOKED`, `LICENCE_EXPIRED` or `UNIT_OUT_OF_SERVICE` |
| What am I signed on to | `GET /sites/{site}/equipment-sessions?associate_id&status=ACTIVE&limit=500` | `200` `{items, nextCursor?}` | asked before a second sign-on when the first answer may have been lost |

Errors are `application/problem+json`, `type` = `https://errors.equipment-management.warehouse-systems.dev/<slug>`; operator copy is in `src/api/equipmentMessages.ts` and a test checks that every slug of the list in `src/api/equipmentMessages.test.ts` has some (`SLUGS`: a slug the service adds to one of these calls goes into that list first), and that each one is named by the spec. A gateway 404 or 405 with no problem document reads "Equipment sign-on is not set up here." The site policy routes and the licence-check routes are not used: the client is configuration-free and the producer enforces its policy at sign-on.

fulfillment-execution's claim refusal `409 equipment-required` (`POST /stations/{id}/task-claims`) has its words in `src/api/problemMessages.ts`; the contract test checks that the spec names the slug.

## Short picks and counts

Count endpoints are inventory-storage's, under `/api/inventory-storage` (client code `src/api/inventoryStorage.ts`).

| Action | Request | Success | Notes |
|---|---|---|---|
| Open count tasks | `GET /count-tasks?siteId=&state=OPEN&limit=500` (follows `nextCursor`) | `200` `{items, nextCursor?}` | no expected quantity |
| Record a count | `POST /bins/{binId}/cycle-counts` `{countedQuantity}` | `200` `{binId, countedQuantity, systemQuantity, discrepancy}` | completes the bin's open task; `systemQuantity` is never shown |

| Code | Status | The operator sees (what) |
|---|---|---|
| `pick-shortage-bin-required` | 422 | This task does not say which bin and item to report. |
| `invalid-pick-shortage` | 422 | The short pick does not fit this task. |
| `pick-shortage-not-a-pick-task` | 422 | Only a pick can be reported short. |
| `bin-not-found` | 404 | The system does not know this bin. |
| `concurrent-modification` | 409 | The bin changed while your count was being recorded. |
| `negative-quantity` | 422 | A count cannot be less than zero. |
| `count-quantity-too-large` | 422 | That count is too large to record. |
