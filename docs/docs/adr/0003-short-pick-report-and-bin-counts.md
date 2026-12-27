---
id: 0003-short-pick-report-and-bin-counts
title: "ADR 0003: Short pick report and bin counts"
sidebar_label: "0003 Short picks and counts"
---

# ADR 0003: Short pick report and bin counts

- Status: accepted (2026-12-27)
- Scope: this client only. What a short pick means and when a bin needs counting belong to `fulfillment-execution` and
  `inventory-storage`.

## Context

A picker who finds too little in a bin had no way to say so: the task could only be completed. `fulfillment-execution`
now takes `POST /tasks/{id}/pick-shortages`, and `inventory-storage` keeps count tasks that the bin's cycle count
completes. The task answer does not publish the pick plan, and `fulfillment-execution` has no count task type yet.

## Decision

1. **The report is part of the pick screen.** A reason, the quantity picked, and optionally the bin (scanned) and SKU.
   The service says when bin and SKU are needed (`pick-shortage-bin-required`); the client does not guess. A scan that
   reads as a product barcode is not accepted as a SKU. The report is a persisted command.
2. **Counting is its own screen** (`/counts`), reading `GET /count-tasks?state=OPEN` for the station's site and
   recording with `POST /bins/{binId}/cycle-counts`. Only a bin with an open task can be counted, and only after its
   label is scanned. 0 is a valid count.
3. **Blind.** The records' quantity is in the service's answer and is never shown.
4. **A count is not queued while offline.** Booked hours later it would be compared with stock that has moved since. A
   count whose answer is lost is persisted and replayed with the same key, so it is not booked twice.

## Consequences

- When a fulfillment-execution count task type exists, counting can move to the claimed task; this screen reads
  inventory-storage directly until then.
- The service books a count as it arrives. It does not yet detect stock that moved between counting and recording, or a
  pick done but not yet completed; either reads as a difference.
- With `inventory-storage` at its default `COUNT_SHORTFALL_MODE=unit`, a shortfall marks whole stock units unlocated.
  Automatic count tasks require `exact`; manual ones do not.
- A short pick while offline on a task that names no bin and SKU is refused when replayed; the operator is told, and
  reports it again if the task is still theirs.
