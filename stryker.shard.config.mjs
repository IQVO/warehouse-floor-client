// One shard of the PR mutation run (ci.yml `mutation-shard` matrix): the full run (stryker.config.json) takes
// about 50 minutes on a GitHub runner the first time, six shards fit the 30-minute budget. Each shard mutates
// its own part of src/ with the settings of stryker.config.json; `scripts/mutation-score.mjs` (job `mutation`)
// adds the shards' reports up and applies thresholds.break to the TOTAL score, so a shard never fails on its own.
// Usage: STRYKER_SHARD=runner|outbox|lib|api|ui|scripts npx stryker run stryker.shard.config.mjs --incremental
import base from "./stryker.config.json" with { type: "json" };

const exclusions = base.mutate.filter((p) => p.startsWith("!"));
// Balanced by the number of tests covering each shard's mutants (the runner and the outbox are covered by every
// screen test, so they are shards of their own); measured on a GitHub runner: each first run stays under ~20 min.
const OUTBOX = ["src/lib/outbox.ts", "src/lib/outboxMigration.ts", "src/lib/connectivity.ts", "src/lib/storage.ts", "src/lib/idempotency.ts"];
const SHARDS = {
  runner: ["src/lib/commands.ts"],
  outbox: OUTBOX,
  lib: ["src/lib/**/*.ts", "!src/lib/commands.ts", ...OUTBOX.map((f) => `!${f}`)],
  api: ["src/api/**/*.ts"],
  // Everything else, so a new folder under src/ is never left out of the gate.
  ui: ["src/**/*.ts", "!src/lib/**", "!src/api/**"],
  // The built-output contract (scripts/check-pwa.mjs): its own shard, so the `ui` shard stays inside its 30 minutes.
  scripts: ["scripts/lib/**/*.mjs"],
};

const shard = process.env.STRYKER_SHARD ?? "";
const mutate = SHARDS[shard];
if (mutate === undefined) throw new Error(`STRYKER_SHARD must be one of ${Object.keys(SHARDS).join(", ")}; got "${shard}"`);

export default {
  ...base,
  mutate: [...mutate, ...exclusions],
  thresholds: { ...base.thresholds, break: null },
};
