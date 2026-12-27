// POST /tasks/{id}/pick-shortages of the fulfillment-execution stub (scripts/stub-api.mjs). The stub's PICK tasks have
// no pick plan, so binId and sku are required, as the service requires them for such a task.
export function reportShortage({ res, body, task: t, instance, problem, send, leaseActive }) {
    const { stationId, reason, pickedQuantity, binId, sku } = body ?? {};
  if (!t) return problem(res, 404, "task-not-found", "Task not found", "usecases: task not found", instance);
  if (t.status === "COMPLETED" || t.status === "SHORTED") return problem(res, 409, "task-already-completed", "Task already completed", "task: already completed", instance);
  if (t.status !== "CLAIMED" || !leaseActive(t)) return problem(res, 409, "task-not-claimed", "Task is not currently claimed", "task: not claimed", instance);
  if (t.leaseStationId !== stationId) return problem(res, 409, "task-not-owner", "Task is claimed by another station", "task: not owner", instance);
  if (t.type !== "PICK") return problem(res, 422, "pick-shortage-not-a-pick-task", "Not a pick task", "task: not a pick", instance);
  if (!["NOT_FOUND", "INSUFFICIENT", "DAMAGED"].includes(reason) || !Number.isInteger(pickedQuantity) || pickedQuantity < 0) {
    return problem(res, 422, "invalid-pick-shortage", "Invalid pick shortage", "task: invalid shortage", instance);
  }
  if (!binId || !sku) return problem(res, 422, "pick-shortage-bin-required", "binId and sku are required", "task: bin required", instance);
  t.status = "SHORTED";
  return send(res, 204);
}
