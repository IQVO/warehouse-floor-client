#!/usr/bin/env node
// Drives the equipment flow in headless Chromium against a running dev server and the stub (`STUB_LEASE_MS=20000
// npm run stub-api`, `FLOOR_API_TARGET=http://localhost:8787 npm run dev`). Prints one line per verified behaviour;
// exits non-zero on the first failure.
//
//   E2E_BASE (default http://localhost:5174)   STUB_URL (default http://localhost:8787)
//   E2E_SHOTS (default ./e2e-shots)            E2E_CHROMIUM = path of an installed Chromium
//
// E2E_MODE=real is not available: Kong does not route /api/equipment-management yet, so the live path answers 404.
// The stub's lease should be short (STUB_LEASE_MS=20000) so the renewal that tells the operator the task went back to
// the pool arrives within the run.
//
// The shift: a station is registered at site WH1 and the operator checks in; signs on to a pallet jack by scanning its
// label; asks for relocation work that needs a lift and is refused with the equipment words (and the one bounded
// re-ask, a new key); signs off; signs on to a reach truck, which first asks for its pre-use check, answered on the
// checklist; claims the task; the truck is taken out of service by a lead (stub control) and the next renewal says the
// task went back to the pool because of it; a unit out of service and a charging one are explained; a defect report whose
// answer is lost is replayed with the SAME key and the unit goes out of service once; at check-out the sign-off goes first.
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const BASE = process.env.E2E_BASE ?? "http://localhost:5174";
const STUB = process.env.STUB_URL ?? "http://localhost:8787";
const SHOTS = process.env.E2E_SHOTS ?? "e2e-shots";
const EQ = "/api/equipment-management";
const FE = "/api/fulfillment-execution";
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
const requests = []; // every /api request the BROWSER made, with its Idempotency-Key
page.on("request", (r) => {
  const u = new URL(r.url());
  if (u.pathname.startsWith("/api/")) requests.push({ method: r.method(), path: u.pathname, key: r.headers()["idempotency-key"] ?? null });
});
const shot = (name) => page.screenshot({ path: `${SHOTS}/equipment-${name}.png` });
const stubLog = async () => (await fetch(`${STUB}/__stub/log`)).json();
const stub = (path, body) => fetch(`${STUB}/__stub/${path}`, { method: "POST", ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
const posts = (suffix) => requests.filter((r) => r.method === "POST" && r.path.endsWith(suffix));
/** Keyboard-wedge emulation on a scan field: focus it, type fast, Enter. */
async function scan(label, code) {
  await page.getByLabel(label).click();
  await page.keyboard.type(code, { delay: 4 });
  await page.keyboard.press("Enter");
}
const scanUnit = (code) => scan("Scan the equipment label", code);
const settle = () => page.waitForTimeout(450); // past the scanner de-bounce

try {
  await stub("reset");
  await stub("tasks", { id: "t-lift", type: "RELOCATE", cpt: "2026-01-01T10:00:00Z", orderRef: "order-lift", requiredCapabilities: [], needsEquipment: ["access:LIFT_HIGH"], relocation: { planId: "plan-1", moveSeq: 1, kind: "Assign", sku: "SKU-1", toBin: "WH1-FWD-A01-01-02-A", ref: "plan-1:1" } });

  // ---- register, check in, and legacy: nothing is asked of equipment-management until the operator signs on ----
  const station = `floor-e2e-eq-${Date.now()}`;
  await page.goto(`${BASE}/`);
  await page.getByLabel("Station ID").fill(station);
  await page.getByLabel("Location code (optional)").fill("WH1-STOR-AMB-A07-01-01-A");
  await page.getByRole("button", { name: "Register station" }).click();
  await page.getByText(`Station ${station} is registered.`).waitFor();
  await scan("Scan your badge", "worker-42");
  await page.getByText("Checked in as worker-42.").waitFor();
  await page.getByLabel("Scan the equipment label").waitFor();
  expect(requests.filter((r) => r.path.startsWith(EQ)).length === 0, "nobody signed on: not one request went to equipment-management");
  await shot("1-card");

  // ---- sign on to a pallet jack; the type's name comes from the producer ----
  await scanUnit("PJ-01");
  await page.getByText("Signed on: PJ-01 (Pallet jack)").waitFor();
  expect((await page.getByRole("button", { name: "Sign off, then check out" }).count()) === 1, "signed on: the check-out button reads \"Sign off, then check out\"");
  await shot("2-signed-on");

  // ---- a task that needs a lift: refused in words; one more ask 3 s later, as a new action ----
  await page.getByRole("button", { name: "Relocate" }).click();
  await page.getByText("The next task needs equipment this station does not hold.").waitFor();
  expect((await page.getByText(/Sign on to a suitable unit \(scan its label\)/).count()) > 0, "the claim refusal says what to do: sign on to a suitable unit, scan its label");
  await page.waitForTimeout(3600);
  const claims = posts("/task-claims");
  expect(claims.length === 2 && claims[0].key !== claims[1].key, "one bounded re-ask 3 s after a fresh sign-on, a new claim with a new key, and no third");
  await page.waitForTimeout(3500);
  expect(posts("/task-claims").length === 2, "the re-ask is not a loop");
  await shot("3-equipment-required");

  // ---- sign off the pallet jack, then the reach truck: its pre-use checklist first ----
  await page.getByRole("button", { name: "Sign off", exact: true }).click();
  await page.getByText("Signed off PJ-01 (Pallet jack).").waitFor();
  await settle();
  await scanUnit("RT-01");
  await page.getByRole("heading", { name: "Pre-use check: RT-01 (Reach truck)" }).waitFor();
  expect((await page.getByText("The horn sounds").count()) === 1, "the checklist is the producer's, in its own words");
  const send = page.getByRole("button", { name: "Send the checklist" });
  expect(await send.isDisabled(), "Send stays locked until every item is answered");
  for (const [item, answer] of [[/The horn sounds/, "OK"], [/The brakes hold/, "Not applicable"], [/The mirror is clean/, "OK"]]) {
    await page.getByRole("group", { name: item }).getByRole("button", { name: answer, exact: true }).click();
  }
  await shot("4-checklist");
  await send.click();
  await page.getByText("Signed on: RT-01 (Reach truck)").waitFor();
  expect(posts("/inspections").length === 1 && posts("/sessions").length === 2, "a PASS signed on at once: one inspection, then the sign-on");
  const keys = [...posts("/inspections"), ...posts("/sessions")].map((r) => r.key);
  expect(new Set(keys).size === keys.length, "every sign-on and inspection carried its own random key");

  // ---- the task is claimed; the truck is taken out of service; the renewal says why the task went back ----
  await page.getByRole("button", { name: "Relocate" }).click();
  await page.getByRole("heading", { name: /RELOCATE task/ }).waitFor();
  await shot("5-task-claimed");
  await stub("equipment-unit", { unit: "RT-01", status: "OUT_OF_SERVICE", reason: "DAMAGE" });
  await page.getByText("Your task went back to the pool because RT-01 is no longer in service.").waitFor({ timeout: 40000 });
  expect(true, "a lead took the truck out of service: the next renewal said the task went back to the pool, because of the unit");
  await shot("6-task-released");
  await page.getByRole("link", { name: "Station", exact: true }).first().click();
  await page.getByLabel("Scan the equipment label").waitFor();

  // ---- units that cannot be used are explained, and nobody is signed on to them ----
  await settle();
  await scanUnit("RT-01");
  await page.getByText("RT-01 is out of service: it is damaged.").waitFor();
  await settle();
  await scanUnit("CH-01");
  await page.getByText("CH-01 is charging.").waitFor();
  expect(posts("/sessions").length === 2, "an out-of-service and a charging unit were read, never signed on to");
  await shot("7-unusable");

  // ---- a defect report whose answer is lost: replayed with the same key, the unit goes out of service once ----
  await settle();
  await scanUnit("PJ-01");
  await page.getByText("Signed on: PJ-01 (Pallet jack)").waitFor();
  await stub("drop-next-response");
  await page.getByRole("button", { name: "Report a problem with this unit" }).click();
  await shot("8-defect-ask");
  await page.getByRole("button", { name: "Report the problem" }).click();
  await page.getByText(/Your defect report is saved on this device/).first().waitFor();
  await page.getByText("Your saved defect report for PJ-01 was sent. The unit is out of service and you are signed off it.").waitFor({ timeout: 30000 });
  const defects = (await stubLog()).filter((e) => e.path === `${EQ}/sites/WH1/equipment-units/PJ-01/defect-reports`);
  expect(defects.length >= 2 && new Set(defects.map((e) => e.key)).size === 1 && defects.some((e) => e.replayed), "the lost defect answer was replayed with the SAME key, and answered from the stored one");

  // ---- check-out: the sign-off goes first ----
  await settle();
  await scanUnit("PJ-02");
  await page.getByText("Signed on: PJ-02 (Pallet jack)").waitFor();
  await page.getByRole("button", { name: "Sign off, then check out" }).click();
  await page.getByText("Checked out.").waitFor();
  const order = requests.filter((r) => r.method === "POST").map((r) => r.path);
  expect(order.at(-1).endsWith(`/stations/${station}/check-outs`) && order.at(-2).endsWith("/sign-offs"), "at check-out the sign-off went first, then the check-out");
  await shot("9-checked-out");

  // ---- the rules of the repo ----
  const all = requests.filter((r) => r.method === "POST");
  expect(all.length > 0 && all.every((r) => r.key), `all ${all.length} commands carried an Idempotency-Key`);
  expect(requests.every((r) => r.path.startsWith(`${FE}/`) || r.path.startsWith(`${EQ}/`)), "every request went to same-origin /api/fulfillment-execution or /api/equipment-management (Kong paths), nothing else");
  console.log(`\nDONE  equipment flow passed (${requests.length} requests)`);
} finally {
  await browser.close();
}
