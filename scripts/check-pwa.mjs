#!/usr/bin/env node
// Checks the BUILT output (dist/) against the PWA contract and the bundle budget; the ci.yml `build` job runs it
// after `npm run build`, `make check` runs it too. Rules and their reasons: scripts/lib/pwaContract.mjs, docs/docs/development/testing.md.
// Usage: node scripts/check-pwa.mjs [dist-dir]   (default: dist)
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { checkDist } from "./lib/pwaContract.mjs";

const dist = resolve(process.argv[2] ?? "dist");
const budget = JSON.parse(readFileSync(new URL("./bundle-budget.json", import.meta.url), "utf8"));
const { problems, measured } = await checkDist(dist, budget);
if (problems.length > 0) {
  console.error(`check-pwa: ${problems.length} problem(s) in ${dist}\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
const kb = (n) => `${(n / 1000).toFixed(1)} kB`;
console.log(
  `check-pwa: ok (manifest, index.html, service worker precache + offline fallback; js ${kb(measured.js.gzip)} gzip of ${kb(budget.jsGzipBytes)}, ` +
    `css ${kb(measured.css.gzip)} of ${kb(budget.cssGzipBytes)}, shell ${kb(measured.all.gzip)} of ${kb(budget.shellGzipBytes)}, ${measured.all.count} files)`,
);
