---
id: equipment-flow
title: Equipment flow
sidebar_label: Equipment flow
---

# Equipment flow (equipment-management)

Some tasks need a truck, a cart or another unit. The operator signs on to a unit at the station, answers its pre-use
check when the site wants one, and signs off at check-out. Every request goes to
`/api/equipment-management/...` through Kong ([API contract](/docs/ecosystem/api-contract#api-contract-equipment-management));
every command carries an `Idempotency-Key` ([Offline and idempotency](./offline-and-idempotency.md)). Decision record:
[ADR 0002](/docs/adr/0002-equipment-sign-on-in-the-floor-client).

:::note Kong route
Kong does not route `/api/equipment-management` yet (warehouse-infra owns that registration). Until it does a deployed
build gets the gateway's 404 and the card says "Equipment sign-on is not set up here." The stub serves it locally
(`make stub-api`), and `make e2e` drives the flow against the stub only.
:::

Code: `src/features/equipment/`. The state lives in `EquipmentProvider.tsx` (mounted inside the station provider, which
is not edited) and `equipmentState.ts`. The wire module is `src/api/equipmentManagement.ts`, the words are in
`src/api/equipmentMessages.ts`.

## It is optional

The client has no configuration, so it cannot know whether a site enforces equipment. The card is always offered to an
occupied station, and nobody has to use it: with nobody signed on, **no request goes to equipment-management** (a test
records zero calls). What tells an operator that a task needs equipment is the claim refusal below.

## The site

Equipment units are addressed by site and unit code. The site is the first segment of the station's location code
(`WH1-STOR-AMB-A07-01-01-A` is at `WH1`). A station with no location code (or one with no `-`) shows a "Site code" field
once; the device keeps the answer under `wfc.equipment.v1`, with a "Change the site" button.

## Screens

1. **Equipment card** on the station screen, shown when someone is checked in.
   - Idle: **Scan the equipment label** (the shared scan field, with Type instead) and a **Pick from the available
     units** list that is read only when it is opened (units that are available or waiting for their check, with the
     type's own name).
   - A scan is read by `readUnitCode`: a GS1 product or carton barcode is refused, anything else must fit the producer's
     unit-code pattern. Then the unit is read and the operator is told in plain words: **available** signs on; **waiting
     for its pre-use check** opens the checklist; **in use** says "Another operator has this unit." (no name, no id of a
     person); **out of service** says why in words (the producer's reason code is mapped to a phrase; an unknown one reads
     "no reason was given"); **charging** says so. Every refusal ends "Choose another unit."
   - Signed on: **Signed on: RT-01 (Reach truck)**, **Sign off**, **Report a problem with this unit** (asks first: it takes
     the unit out of service and signs the operator off it). Sign-off is disabled while a task is held.
2. **Pre-use checklist** at `/equipment/inspection/:code`: the unit's type pins a checklist version; the screen shows
   that version's own text, one tap per item (OK, Defect and, where the item allows it, Not applicable). Nothing is typed,
   no photo. Send is locked until every item is answered. A pass signs on at once and returns to the station. A fail
   says "RT-01 has been taken out of service. Choose another unit." and names what failed from the checklist's text; there
   is no retry on the same unit. A checklist that changed under the operator is reloaded.
3. **Check out.** While a session is held the button reads **Sign off, then check out**: the sign-off is sent first, then
   the existing check-out. Both are saved on the device, so a dead network keeps their order.

## Commands, keys and replays

| Command | Request | Mode | Key |
|---|---|---|---|
| Sign on | `POST /sites/{site}/equipment-units/{code}/sessions` `{associate_id, station_id?}` | online only (`persist:false`) | random per submission, never stored |
| Pre-use check | `POST /sites/{site}/equipment-units/{code}/inspections` `{associate_id, template_version, answers}` | online only | random per submission, never stored |
| Sign off | `POST /equipment-sessions/{id}/sign-offs` (no body) | saved on the device, `dedupeId equipment-sign-off:<session>` | reused on every retry and after a reload |
| Report a defect | `POST /sites/{site}/equipment-units/{code}/defect-reports` (no body) | saved, `dedupeId equipment-defect:<site>:<unit>` | reused on every retry and after a reload |

`associate_id` is the badge the operator checked in with. A key is never built from the person, the unit or the station:
the producer replays a stored answer for 24 hours, so a derived key would make tomorrow's sign-on to the same unit do
nothing.

- **Sign-on and the check are not queued.** Offline (or a lost request) the screen says so and that nothing was saved; the
  operator repeats it. A sign-on whose answer may have been lost is reconciled before another is sent: the client asks
  for the associate's active sessions and adopts the one that exists.
- **Sign-off and the defect report are saved.** A sign-off saved offline is said as saved ("Your sign-off is saved on this
  device"), never as done. A sign-off is addressed by the session id, so a replay hours later can only end that session
  and the producer answers an ended session as it is stored. A saved defect report keeps the session on the card until
  the answer arrives; a replayed answer is said by the provider whichever screen is open.
- **After a reload** the device asks once whether its sign-on is still on record. An ended one is dropped and said.
- **A session that no longer matches the station** (it was registered again, another badge checked in) is ended on the
  server by its id.

## Refusals and words

| What happens | What the operator reads |
|---|---|
| claim answers `409 equipment-required` | "The next task needs equipment this station does not hold." Sign on to a suitable unit (scan its label), then pull work again. If you are already signed on, ask your lead. |
| the same, less than 30 s after a sign-on | the same words, then one more claim 3 s later (a new action with a new key; one per sign-on, not a loop): the producer's event may not have been applied yet |
| a renew or complete answers `task-not-claimed` and the sign-on has ended | "Your task went back to the pool because RT-01 is no longer in service." (or: the sign-on ran out, a licence no longer holds, a supervisor signed you off) |
| sign-on `409 inspection-required` | "This unit needs a fresh pre-use check before you can sign on." and the checklist opens |
| any other slug | `src/api/equipmentMessages.ts`; one the build does not know shows the service's category title and "call your lead" |

The client displays unit types, unit codes, checklist text and the units list in the producer's words and holds no
vocabulary of its own. Capabilities (`access:LIFT_HIGH`, `hu:pallet`, `equip:reach-truck`) are never shown. The only
words it keeps are for the closed lists of the spec (unit status, out-of-service reason, answer, session end reason); a
contract test checks each list against the producer.
