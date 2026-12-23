// One shard of the PR mutation run (ci.yml `mutation-shard` matrix): the full run (stryker.config.json) takes
// about 50 minutes on a GitHub runner the first time, six shards fit the 30-minute budget. Each shard mutates
// its own part of src/ with the settings of stryker.config.json; `scripts/mutation-score.mjs` (job `mutation`)
// adds the shards' reports up and applies thresholds.break to the TOTAL score, so a shard never fails on its own.
// Usage: STRYKER_SHARD=runner|outbox|lib|api|ui|scripts npx stryker run stryker.shard.config.mjs --incremental
import { readFileSync, writeFileSync } from "node:fs";
import { matchesGlob } from "node:path";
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

// The restored incremental file is often develop's FULL weekly run, and Stryker copies every file it holds into the
// report, also the ones outside `mutate`: the shards then overlap and the total cannot be added up. Keep only this
// shard's files.
let restored;
try {
  restored = readFileSync(base.incrementalFile, "utf8");
} catch (error) {
  if (error.code !== "ENOENT") throw error; // no restored result yet: nothing to prune
}
if (restored !== undefined) {
  const owns = (file) =>
    [...mutate, ...exclusions].reduce(
      (kept, p) => (p.startsWith("!") ? kept && !matchesGlob(file, p.slice(1)) : kept || matchesGlob(file, p)),
      false,
    );
  const previous = JSON.parse(restored);
  previous.files = Object.fromEntries(Object.entries(previous.files ?? {}).filter(([file]) => owns(file)));
  writeFileSync(base.incrementalFile, JSON.stringify(previous));
}

export default {
  ...base,
  mutate: [...mutate, ...exclusions],
  thresholds: { ...base.thresholds, break: null },
};
