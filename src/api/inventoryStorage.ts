import type { CommandRunner, Outcome } from "../lib/commands";
import { listAll } from "./yardManagement";

/**
 * inventory-storage, as far as counting a bin needs it: the OPEN count tasks and the cycle count that completes
 * one (ADR 0063 there). A task carries no expected quantity, and the count screen never shows the records' one.
 */
export const INVENTORY_BASE = "/api/inventory-storage";

export interface CountTask {
  id: string;
  siteId?: string;
  binId: string;
  sku?: string;
  reason: string;
  dueAt: string;
  blind: boolean;
  state: "OPEN" | "COMPLETED";
  raisedAt: string;
}

export interface CycleCountResult {
  binId?: string;
  countedQuantity?: number;
  discrepancy?: boolean;
}

export const inventoryReads = {
  listOpenCountTasks: (siteId: string, fetchFn?: typeof fetch) => listAll<CountTask>(`${INVENTORY_BASE}/count-tasks`, { siteId, state: "OPEN" }, fetchFn),
};

export function inventoryStorageApi(runner: CommandRunner) {
  return {
    /** Books the bin-wide count; the service completes the bin's open task with it. A recount is a new action. */
    recordCycleCount(task: Pick<CountTask, "id" | "binId">, countedQuantity: number): Promise<Outcome<CycleCountResult>> {
      return runner.submit<CycleCountResult>({
        kind: "cycle-count",
        path: `${INVENTORY_BASE}/bins/${encodeURIComponent(task.binId)}/cycle-counts`,
        body: { countedQuantity },
        dedupeId: `cycle-count:${task.id}`,
        meta: { countTaskId: task.id, binId: task.binId },
      });
    },
  };
}
