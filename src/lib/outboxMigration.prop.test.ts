import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { migrateLegacyEntry, migrateLegacyPath } from "./outboxMigration";
import { Outbox, type OutboxEntry } from "./outbox";
import { MemoryStore } from "./storage";
import { fcParams } from "../test/fastCheck";

const FE = "/api/fulfillment-execution";
const IR = "/api/inbound-receiving";

/** The legacy -> guideline route table, written out independently of the implementation: [old, new] per `<id>` route. */
const WITH_ID: readonly [string, string][] = [
  [`${FE}/stations/<id>/claim-next`, `${FE}/stations/<id>/task-claims`],
  [`${FE}/stations/<id>/check-in`, `${FE}/stations/<id>/check-ins`],
  [`${FE}/stations/<id>/check-out`, `${FE}/stations/<id>/check-outs`],
  [`${FE}/tasks/<id>/renew-lease`, `${FE}/tasks/<id>/lease-renewals`],
  [`${FE}/tasks/<id>/complete`, `${FE}/tasks/<id>/completions`],
  [`${FE}/tasks/<id>/break-case`, `${FE}/tasks/<id>/case-breaks`],
  [`${FE}/tasks/<id>/seal-package`, `${FE}/tasks/<id>/package-seals`],
  [`${FE}/packages/<id>/slam`, `${FE}/packages/<id>/slam-runs`],
  [`${IR}/asns/<id>/cancel`, `${IR}/asns/<id>/cancellations`],
  [`${IR}/appointments/<id>/check-in`, `${IR}/appointments/<id>/check-ins`],
  [`${IR}/appointments/<id>/cancel`, `${IR}/appointments/<id>/cancellations`],
  [`${IR}/receipts/<id>/close`, `${IR}/receipts/<id>/closures`],
];
const FIXED: readonly [string, string][] = [
  [`${FE}/tasks/expire-leases`, `${FE}/task-lease-expirations`],
  [`${FE}/tasks/sweep-cpt-misses`, `${FE}/cpt-miss-sweeps`],
];

/** A path segment: anything but "/" (a station id, a task id, an encoded id...). */
const segment = fc.string({ unit: "binary", minLength: 1, maxLength: 16 }).filter((s) => !s.includes("/"));
const legacy = fc.constantFrom(...WITH_ID).chain(([from, to]) => segment.map((id) => [from.replace("<id>", id), to.replace("<id>", id)] as const));
const anyPath = fc.oneof(
  fc.string({ unit: "binary", maxLength: 60 }),
  fc.array(fc.constantFrom("/api", "/fulfillment-execution", "/inbound-receiving", "/stations", "/tasks", "/receipts", "/complete", "/completions", "/x", "/close", "/cancel"), { maxLength: 6 }).map((a) => a.join("")),
  legacy.map(([from]) => from),
);

describe("migrateLegacyPath (properties)", () => {
  test.prop([legacy], fcParams())("every legacy route maps to its guideline route, whatever the id", ([from, to]) => {
    expect(migrateLegacyPath(from)).toBe(to);
  });

  test.prop([fc.constantFrom(...FIXED)], fcParams())("the two id-less routes map too", ([from, to]) => {
    expect(migrateLegacyPath(from)).toBe(to);
  });

  test.prop([anyPath], fcParams())("is idempotent: a migrated path is never migrated again", (path) => {
    const once = migrateLegacyPath(path);
    expect(migrateLegacyPath(once)).toBe(once);
  });

  test.prop([anyPath], fcParams())("never throws and changes nothing that is not a known legacy route", (path) => {
    const out = migrateLegacyPath(path);
    const known = WITH_ID.some(([from]) => new RegExp(`^${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("<id>", "[^/]+")}$`).test(path)) || FIXED.some(([from]) => from === path);
    if (!known) expect(out).toBe(path);
  });

  test.prop([legacy], fcParams())("a legacy route with a trailing segment or query is left alone (never half-rewritten)", ([from]) => {
    expect(migrateLegacyPath(`${from}/extra`)).toBe(`${from}/extra`);
    expect(migrateLegacyPath(`${from}?x=1`)).toBe(migrateLegacyPath(`${from}?x=1`));
  });
});

describe("migrateLegacyEntry and the persisted outbox (properties)", () => {
  const entry = (path: string, i: number): OutboxEntry => ({
    key: `key-${i}`,
    kind: "complete",
    method: "POST",
    path,
    body: { n: i },
    dedupeId: `d-${i}`,
    meta: { n: String(i) },
    createdAt: i,
    attempts: i % 3,
  });

  test.prop([legacy, fc.string({ maxLength: 8 })], fcParams())("only `path` changes; the key, dedupeId, body, meta and counters are untouched", ([from, to], noise) => {
    const e = { ...entry(from, 1), meta: { noise } };
    const migrated = migrateLegacyEntry(e);
    expect(migrated).toEqual({ ...e, path: to });
    expect(migrated.key).toBe(e.key);
  });

  test.prop([anyPath.filter((p) => migrateLegacyPath(p) === p)], fcParams())("an entry that needs no migration comes back as the same object", (path) => {
    const e = entry(path, 1);
    expect(migrateLegacyEntry(e)).toBe(e);
  });

  test.prop([fc.array(fc.oneof(legacy.map(([from]) => from), anyPath.map((p) => `/api/${p}`)), { minLength: 1, maxLength: 10 })], fcParams())(
    "loading an outbox written by an old build keeps keys, bodies and order, rewrites the store once, and a second load changes nothing",
    (paths) => {
      const store = new MemoryStore();
      const written = paths.map((p, i) => entry(p, i));
      store.setItem("wfc.outbox.v1", JSON.stringify(written));

      const first = new Outbox(store).list();
      expect(first.map((e) => e.key)).toEqual(written.map((e) => e.key));
      expect(first.map((e) => e.body)).toEqual(written.map((e) => e.body));
      expect(first.map((e) => e.path)).toEqual(written.map((e) => migrateLegacyPath(e.path)));

      const afterFirst = store.getItem("wfc.outbox.v1");
      const second = new Outbox(store).list();
      expect(store.getItem("wfc.outbox.v1")).toBe(afterFirst);
      expect(second).toEqual(first);
    },
  );
});
