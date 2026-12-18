/**
 * A value from a lookup table by a key that came from outside (a problem `type` slug, a finding kind, a reason
 * code). Own keys only: "constructor", "toString" or "__proto__" in a plain-object table would answer with a
 * function from Object.prototype, not "unknown".
 */
export function own<T>(table: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** A non-null, non-array object: the minimum a service answer must be before a field is read from it. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
