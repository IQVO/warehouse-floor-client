---
id: 0002-equipment-sign-on-in-the-floor-client
title: "ADR 0002: Equipment sign-on, pre-use check, defect report and sign-off"
sidebar_label: "0002 Equipment sign-on"
---

# ADR 0002: Equipment sign-on, pre-use check, defect report and sign-off

- Status: accepted (2026-12-26)
- Scope: this client only. The equipment rules (what a unit grants, what a site enforces, how a session ends) belong to
  `equipment-management`; this client renders what its OpenAPI publishes and sends the commands it accepts.

## Context

Some tasks can only be done with a truck, a cart or another unit. `equipment-management` owns the units, their
pre-use checklists and the sessions (an associate signed on to a unit). `fulfillment-execution` refuses a claim with
`equipment-required` when the next task needs equipment the station's occupant does not hold. The person at the station
needs a way to sign on to a unit, answer its pre-use check, report a defect and sign off, and needs plain words when a
claim is refused or a task goes back to the pool.

Constraints that came from the code:

- The client is configuration-free at runtime (no `VITE_*`, no `/config.json`), so it cannot know a site's policy.
- `CommandSpec.method` is `POST` or `PUT`, so every equipment command is a noun `POST`.
- `StationProvider.tsx` is close to the 300-line limit that the repo's lint enforces on non-test files.
- One context's screen calls only that context's API; a flow that needs two contexts makes two explicit calls.

## Decision

1. **A feature folder with its own provider.** Everything lives in `src/features/equipment/`, with its own provider
   mounted inside `StationProvider` (it reads the station and the occupant). `StationProvider.tsx`, `stationState.ts`
   and `fulfillmentExecution.ts` are not edited. `StationScreen` gains one card and a check-out wrapper.
2. **An API module per context.** `src/api/equipmentManagement.ts` (base `/api/equipment-management`, same origin,
   through Kong) and `src/api/equipmentMessages.ts`. Check-in (fulfillment-execution) and sign-on (equipment-management)
   are two calls with two notices; no call goes through a backend-for-frontend.
3. **The producer's OpenAPI decides the routes.** Units are addressed by site and unit code
   (`/sites/{site}/equipment-units/{code}`), sessions by their id. The site comes from the first segment of the
   station's location code; when the station has none, the operator enters the site code once and the device keeps it.
4. **Online-only commands.** Sign-on and the pre-use inspection depend on live state and must not be replayed hours
   later, so they run with `persist: false` (the mode the lease renewal uses): a fresh key per submission, never
   stored, offline gives `unsent`. A lost sign-on answer is reconciled by reading the associate's active session
   before the operator submits again.
5. **Persisted commands.** Sign-off and the defect report are facts that must survive a dead network. Sign-off is
   `POST /equipment-sessions/{id}/sign-offs`, addressed by the session id, so a replay hours later can only end that
   session; the producer answers an ended session as it is stored, so a repeat is harmless. The defect report is
   addressed by the unit and carries no body. Their `dedupeId` values are `equipment-sign-off:<session id>` and
   `equipment-defect:<site>:<unit code>`.
6. **Random keys, never derived.** Every key comes from `newIdempotencyKey()` once per operator action. A key built from
   the associate, the unit or the station would replay a stored sign-on for 24 hours and make a second sign-on to the
   same unit silently do nothing.
7. **Sign-off at check-out.** While a session is held the check-out button reads "Sign off, then check out": it sends
   the sign-off, then the existing check-out. Both are persisted, so the first-in-first-out outbox keeps the order. The
   button stays disabled while a task is held, as before, which also removes the race with the server releasing the
   task.
8. **Words for what the client cannot cause.** `equipment-required` (fulfillment-execution) and every
   equipment-management slug the screens can meet get operator wording. A renew or complete that answers
   `task-not-claimed` while a session is held makes the provider read the session; when it has ended, the notice says
   why the task went back to the pool.
9. **No vocabulary in the client.** Unit types, units, checklist items and capabilities are shown in the words the
   producer sends. The client holds words only for the closed status, reason and answer enums, and a test judges each
   against the producer's OpenAPI.
10. **Optional by construction.** The equipment card is always offered to an occupied station. When nobody signs on, no
    request goes to `equipment-management` (a test records zero calls).

## Consequences

- Until Kong registers `/api/equipment-management`, the live path answers 404 and the card says equipment is not set up
  here. The stub API stands in for it locally.
- A defect report is addressed by the unit, not the session (the producer's route). A report queued on a dead network
  and replayed after the unit changed hands is refused by the producer unless the unit is in use; the client says what
  the producer answered.
- The producers' specs are read from their `develop` branches by the contract tests, as for the other contexts.
