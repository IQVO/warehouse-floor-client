// In-memory stand-in for inventory-storage's count tasks and cycle count (apis/openapi.yaml on its develop), for
// scripts/stub-api.mjs. Site WH1: one MANUAL count task, bin WH1-STOR-AMB-A01-01-01-A, 9 units on the records.
// A cycle count of the bin completes its open task; the Idempotency-Key replay is the server's (stub-api.mjs).
export const INVENTORY = "/api/inventory-storage";
const ERR = "https://errors.inventory-storage.warehouse-systems.dev";
export const COUNT_BIN = "WH1-STOR-AMB-A01-01-01-A";

export function createCountStub({ send }) {
  let tasks, onHand;
  const problem = (res, status, slug, title, path) => send(res, status, { type: `${ERR}/${slug}`, title, status, detail: title, instance: path });

  function reset() {
    onHand = new Map([[COUNT_BIN, 9]]);
    tasks = [{ id: "ct-stub-1", siteId: "WH1", binId: COUNT_BIN, reason: "MANUAL", dueAt: "2026-12-27T09:00:00Z", blind: true, state: "OPEN", raisedAt: "2026-12-26T09:00:00Z" }];
  }
  reset();

  /** true when this request was inventory-storage's (and has been answered). */
  function handle(path, method, body, res, query) {
    if (!path.startsWith(`${INVENTORY}/`)) return false;
    if (method === "GET" && path === `${INVENTORY}/count-tasks`) {
      const items = tasks.filter((t) => ["siteId", "state", "binId"].every((k) => query.get(k) === null || t[k] === query.get(k)));
      send(res, 200, { items });
      return true;
    }
    const m = path.match(new RegExp(`^${INVENTORY}/bins/([^/]+)/cycle-counts$`));
    if (method === "POST" && m) {
      const binId = decodeURIComponent(m[1]);
      const counted = body?.countedQuantity;
      if (!onHand.has(binId)) problem(res, 404, "bin-not-found", "Bin not found", path);
      else if (!Number.isInteger(counted)) problem(res, 400, "counted-quantity-required", "countedQuantity is required", path);
      else if (counted < 0) problem(res, 422, "negative-quantity", "Quantity must not be negative", path);
      else {
        const systemQuantity = onHand.get(binId);
        for (const t of tasks) if (t.binId === binId) t.state = "COMPLETED";
        send(res, 200, { binId, countedQuantity: counted, systemQuantity, discrepancy: counted !== systemQuantity });
      }
      return true;
    }
    problem(res, 404, "resource-not-found", "No such route", path);
    return true;
  }

  return { reset, handle };
}
