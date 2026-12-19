// One shard of the PR mutation run (ci.yml `mutation-shard` matrix): the full run (stryker.config.json) takes
// about 50 minutes on a GitHub runner the first time, three shards fit the 30-minute budget. Each shard mutates
// its own part of src/ with the settings of stryker.config.json; `scripts/mutation-score.mjs` (job `mutation`)
// adds the shards' reports up and applies thresholds.break to the TOTAL score, so a shard never fails on its own.
// Usage: STRYKER_SHARD=lib|api|ui npx stryker run stryker.shard.config.mjs --incremental
import base from "./stryker.config.json" with { type: "json" };

const exclusions = base.mutate.filter((p) => p.startsWith("!"));
const SHARDS = {
  lib: ["src/lib/**/*.ts"],
  api: ["src/api/**/*.ts"],
  // Everything else, so a new folder under src/ is never left out of the gate.
  ui: ["src/**/*.ts", "!src/lib/**", "!src/api/**"],
};

const shard = process.env.STRYKER_SHARD ?? "";
const mutate = SHARDS[shard];
if (mutate === undefined) throw new Error(`STRYKER_SHARD must be one of ${Object.keys(SHARDS).join(", ")}; got "${shard}"`);

export default {
  ...base,
  mutate: [...mutate, ...exclusions],
  thresholds: { ...base.thresholds, break: null },
};
