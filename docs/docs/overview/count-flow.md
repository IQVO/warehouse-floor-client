---
id: count-flow
title: Short picks and counts
sidebar_label: Count flow
---

# Short picks and counts

Decision: [ADR 0003](../adr/0003-short-pick-report-and-bin-counts.md). Endpoints and error copy:
[API contract](../ecosystem/api-contract.md#short-picks-and-counts).

## Short pick (on a PICK task)

1. **Report a short pick**.
2. Choose what is wrong (nothing there, not enough, damaged) and enter how many were picked. After item scans the
   quantity and SKU are filled in.
3. If the task does not name the bin and item (the screen says so), scan the bin and scan or type the SKU.
4. **Send short pick**. The task closes; it is not completed. Recovering the order stays with the lead.

## Counts (`/counts`)

1. The list shows the open count tasks of the station's site (the first segment of its location code; otherwise the
   operator enters it once and the device keeps it).
2. Scan the bin. Only a bin on the list is accepted.
3. Count every unit in the bin, of all items, enter the number (0 is valid) and **Record count**.
4. The screen says whether it matches the records, never what they hold.

Offline, the count is not sent. A lost answer is saved and replayed with the same key; its result is shown once.
