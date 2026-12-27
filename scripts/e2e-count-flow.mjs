#!/usr/bin/env node
// Drives the short pick report and the count screen in headless Chromium against a running dev server and the stub
// (`npm run stub-api`, `FLOOR_API_TARGET=http://localhost:8787 npm run dev`). Prints one line per verified
// behaviour; exits non-zero on the first failure. Stub only: against a real site it would end a task and book a count.
//
//   E2E_BASE (default http://localhost:5174)   STUB_URL (default http://localhost:8787)
//   E2E_SHOTS (default ./e2e-shots)            E2E_CHROMIUM = path of an installed Chromium
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.E2E_BASE ?? "http://localhost:5174";
const STUB = process.env.STUB_URL ?? "http://localhost:8787";
const SHOTS = process.env.E2E_SHOTS ?? "e2e-shots";
const BIN = "WH1-STOR-AMB-A01-01-01-A";
mkdirSync(SHOTS, { recursive: true });

function expect(cond, msg) {
  if (!cond) {
    console.error(`FAIL  ${msg}`);
    process.exitCode = 1;
    throw new Error(msg);
  }
  console.log(`PASS  ${msg}`);
}

const browser = await chromium.launch(process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM } : {});
const context = await browser.newContext({ viewport: { width: 420, height: 860 }, hasTouch: true });
const page = await context.newPage();
const requests = [];
page.on("request", (r) => {
  const u = new URL(r.url());
  if (u.pathname.startsWith("/api/")) requests.push({ method: r.method(), path: u.pathname, key: r.headers()["idempotency-key"] ?? null });
});
const shot = (name) => page.screenshot({ path: `${SHOTS}/count-${name}.png` });
const posts = (suffix) => requests.filter((r) => r.method === "POST" && r.path.endsWith(suffix));
async function scan(label, code) {
  await page.getByLabel(label).click();
  await page.keyboard.type(code, { delay: 4 });
  await page.keyboard.press("Enter");
}

try {
  await fetch(`${STUB}/__stub/reset`, { method: "POST" });
  const station = `floor-e2e-count-${Date.now()}`;
  await page.goto(`${BASE}/`);
  await page.getByLabel("Station ID").fill(station);
  await page.getByLabel("Location code (optional)").fill(BIN);
  await page.getByRole("button", { name: "Register station" }).click();
  await page.getByText(`Station ${station} is registered.`).waitFor();
  await scan("Scan your badge", "worker-42");
  await page.getByText("Checked in as worker-42.").waitFor();

  // ---- a short pick: the task names no bin, the service says so, the operator adds bin and SKU ----
  await page.getByRole("button", { name: "Pick", exact: true }).click();
  await page.getByRole("button", { name: "Report a short pick" }).click();
  await page.getByRole("radio", { name: "Nothing there" }).check();
  await page.getByLabel("How many did you pick?").fill("0");
  await page.getByRole("button", { name: "Send short pick" }).click();
  await page.getByText("This task does not say which bin and item to report.").waitFor();
  expect((await page.getByLabel("How many did you pick?").inputValue()) === "0", "refused: the form keeps what was entered");
  await scan("Scan the bin you picked from", BIN);
  await scan("Scan or type the SKU asked for", "SKU-1");
  await shot("1-short");
  await page.getByRole("button", { name: "Send short pick" }).click();
  await page.getByText("Short pick reported. The task is closed.").waitFor();
  const shorts = posts("/pick-shortages");
  expect(shorts.length === 2 && shorts[0].key !== shorts[1].key, "the corrected report is a new action with a new key");

  // ---- the count: blind, at the scanned bin ----
  await page.getByRole("link", { name: "Counts" }).click();
  await page.getByRole("list", { name: "Bins to count" }).waitFor();
  await shot("2-list");
  await scan("Scan the bin you are counting", BIN);
  await page.getByLabel("Units in the bin").fill("8");
  await page.getByRole("button", { name: "Record count" }).click();
  await page.getByText(`Count of ${BIN} recorded: it differs from the records.`).waitFor();
  await page.getByText("No bin is waiting to be counted.").waitFor();
  await shot("3-counted");
  expect(posts("/cycle-counts").length === 1, "one cycle count, and the task left the list");
  expect(requests.filter((r) => r.method === "POST").every((r) => r.key), "every command carried an Idempotency-Key");
  console.log(`\nDONE  short pick and count flow passed (${requests.length} requests)`);
} finally {
  await browser.close();
}
