#!/usr/bin/env node
// Total mutation score of several StrykerJS JSON reports (mutation-testing-elements schema), checked against
// thresholds.break of stryker.config.json. Used by the ci.yml `mutation` job after the `mutation-shard` matrix.
// Score as Stryker computes it: (killed + timeout) / (killed + timeout + survived + no coverage); ignored mutants,
// compile and runtime errors do not count.
// Usage: node scripts/mutation-score.mjs <report.json>...
import { readFileSync } from "node:fs";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("usage: node scripts/mutation-score.mjs <mutation.json>...");
  process.exit(2);
}
const config = JSON.parse(readFileSync(new URL("../stryker.config.json", import.meta.url), "utf8"));
const breakAt = config.thresholds?.break;

const count = { Killed: 0, Timeout: 0, Survived: 0, NoCoverage: 0, other: 0 };
const seen = new Set();
for (const file of files) {
  const report = JSON.parse(readFileSync(file, "utf8"));
  for (const [name, entry] of Object.entries(report.files ?? {})) {
    if (seen.has(name)) throw new Error(`${name} is in two shards: the shards must not overlap`);
    seen.add(name);
    for (const m of entry.mutants ?? []) {
      if (m.status in count) count[m.status] += 1;
      else count.other += 1;
    }
  }
}
const detected = count.Killed + count.Timeout;
const valid = detected + count.Survived + count.NoCoverage;
if (valid === 0) {
  console.error("no valid mutant in the reports: did a shard fail before writing its report?");
  process.exit(1);
}
const score = (100 * detected) / valid;
console.log(`files ${seen.size}, killed ${count.Killed}, timeout ${count.Timeout}, survived ${count.Survived}, no coverage ${count.NoCoverage}, not counted ${count.other}`);
console.log(`mutation score ${score.toFixed(2)} (break ${String(breakAt)})`);
if (typeof breakAt === "number" && score < breakAt) {
  console.error(`::error::mutation score ${score.toFixed(2)} is below thresholds.break ${breakAt} (stryker.config.json)`);
  process.exit(1);
}
