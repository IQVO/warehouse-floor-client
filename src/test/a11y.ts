import axe from "axe-core";
import { expect } from "vitest";
import type { AxeResults, Result } from "axe-core";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Read from disk, not `?raw`: the kit is a `file:` sibling outside the Vite root, which Vite refuses to serve.
const floorCss = readFileSync(resolve(process.cwd(), "src/styles/floor.css"), "utf8");
const tokensCss = readFileSync(resolve(process.cwd(), "node_modules/@warehouse/ui-kit/dist/ui-kit.css"), "utf8");

/**
 * Accessibility oracle for the rendered screens (axe-core, the engine behind every mainstream a11y checker) plus
 * the two rules that matter for a person holding a scanner in gloves. See docs/development/testing.md.
 *
 * Two axe rules are off, with the reason, because jsdom cannot answer them and a rule that always passes or
 * always fails is noise:
 *  - `color-contrast`: jsdom has no layout or computed colour. Contrast is pinned on the kit's design tokens
 *    (`src/tokens/tokens.test.ts` in warehouse-ui-kit), which this client uses and never overrides.
 *  - `region`: the test renders a screen inside the shell, but a fragment is not a page; "all content in
 *    landmarks" is a page-level rule.
 * Everything else axe ships for the WCAG 2.x A/AA tags stays on.
 */
const OPTIONS: axe.RunOptions = {
  runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "best-practice"] },
  rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
};

export async function a11yViolations(root: Element): Promise<Result[]> {
  const results: AxeResults = await axe.run(root, OPTIONS);
  return results.violations;
}

/** One line per violation: rule id, impact, the offending markup. Shown in the failure message. */
export function describeViolations(violations: Result[]): string {
  return violations
    .map((v) => `${v.id} (${v.impact ?? "n/a"}): ${v.help}\n${v.nodes.map((n) => `    ${n.html}`).join("\n")}`)
    .join("\n");
}

// ---------------------------------------------------------------------------------------------------------------
// Floor rule 1: every interactive element has an accessible name.
// ---------------------------------------------------------------------------------------------------------------

/** What a person can tap, type into or focus. `hidden`/`display:none` elements are not on the screen, so not here. */
const INTERACTIVE =
  "a[href], button, input:not([type=hidden]), select, textarea, summary, [role=button], [role=link], [role=checkbox], [role=tab], [role=switch], [tabindex]:not([tabindex='-1'])";

/** The axe rules that decide whether a control has a name; together they cover every selector above. */
const NAME_RULES = [
  "button-name", "link-name", "label", "select-name", "input-button-name", "input-image-alt", "summary-name",
  "aria-command-name", "aria-input-field-name", "aria-toggle-field-name",
];

function isShown(el: Element): boolean {
  for (let n: Element | null = el; n !== null; n = n.parentElement) {
    if (n.hasAttribute("hidden") || n.getAttribute("aria-hidden") === "true") return false;
    const s = getComputedStyle(n);
    if (s.display === "none" || s.visibility === "hidden") return false;
    // jsdom has no layout: a closed <details> keeps its content in the tree although the screen does not show it.
    const box = n.parentElement;
    if (box instanceof HTMLDetailsElement && !box.open && n.tagName !== "SUMMARY") return false;
  }
  return true;
}

export function interactiveElements(root: Element): Element[] {
  return [...root.querySelectorAll(INTERACTIVE)].filter(isShown);
}

function describeEl(el: Element): string {
  return el.outerHTML.length > 160 ? `${el.outerHTML.slice(0, 160)}...` : el.outerHTML;
}

/**
 * Interactive elements that have no accessible name, or that no naming rule looked at (an element axe does not
 * judge is an element this test cannot vouch for). Empty array = every control on the screen is named.
 */
export async function unnamedInteractive(root: Element): Promise<string[]> {
  const results = await axe.run(root, { runOnly: { type: "rule", values: NAME_RULES } });
  const failed = new Set<Element>();
  for (const v of results.violations) for (const n of v.nodes) failed.add(root.ownerDocument.querySelector(n.target.join(" ")) ?? root);
  const judged = new Set<Element>();
  for (const r of [...results.passes, ...results.violations]) {
    for (const n of r.nodes) for (const el of root.ownerDocument.querySelectorAll(n.target.join(" "))) judged.add(el);
  }
  const problems: string[] = [];
  for (const el of interactiveElements(root)) {
    if (failed.has(el)) problems.push(`no accessible name: ${describeEl(el)}`);
    else if (!judged.has(el)) problems.push(`not judged by any naming rule: ${describeEl(el)}`);
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------
// Floor rule 2: touch targets of at least 44 CSS px (WCAG 2.5.5 / Apple HIG) wherever jsdom can see the size.
// ---------------------------------------------------------------------------------------------------------------

/** The floor rule is 44px; floor.css sets 56px (72px on the primary action), which leaves headroom on purpose. */
export const MIN_TOUCH_PX = 44;

let installed = false;
/** Puts the app's stylesheets in the document: vitest runs with `css: false`, so none of them is applied otherwise. */
export function installFloorStyles(): void {
  if (installed) return;
  installed = true;
  const style = document.createElement("style");
  style.setAttribute("data-floor-test-styles", "");
  style.textContent = `${tokensCss}\n${floorCss}`;
  document.head.append(style);
}

/** Custom properties declared at :root by the kit's tokens, so a `var(--wh-...)` size resolves like in a browser. */
function rootTokens(): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of tokensCss.matchAll(/(--wh-[\w-]+)\s*:\s*([^;]+);/g)) map.set(m[1] ?? "", (m[2] ?? "").trim());
  return map;
}

/** `56px`, `3.5rem`, `var(--wh-space-7)` or `calc`-free sizes -> px; undefined when jsdom has no usable value. */
export function toPx(value: string, tokens: Map<string, string> = rootTokens(), depth = 0): number | undefined {
  const v = value.trim();
  const ref = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.+))?\)$/.exec(v);
  if (ref !== null && depth < 5) {
    const next = tokens.get(ref[1] ?? "") ?? ref[2];
    return next === undefined ? undefined : toPx(next, tokens, depth + 1);
  }
  const m = /^(-?\d*\.?\d+)(px|rem|em)?$/.exec(v);
  if (m === null) return undefined;
  const n = Number(m[1]);
  return m[2] === "rem" || m[2] === "em" ? n * 16 : n;
}

/**
 * The height a control is guaranteed (declared `min-height`, else `height`), or undefined when nothing says.
 * Inline elements have no box height of their own; a link in running text is not a floor control (see below).
 */
export function declaredHeight(el: Element): number | undefined {
  const s = getComputedStyle(el);
  const heights = [s.minHeight, s.height].map((h) => (h === "" || h === "auto" || h === "0px" ? undefined : toPx(h)));
  const found = heights.filter((h): h is number => h !== undefined);
  return found.length === 0 ? undefined : Math.max(...found);
}

/**
 * Controls whose guaranteed height is below the minimum, or that declare none at all. Form controls and buttons
 * are always checked; so is every other interactive element. Disabled controls are checked too: a disabled
 * "Complete" that is 20px tall becomes a 20px tap target the moment the scan is accepted.
 */
export function smallTouchTargets(root: Element, min: number = MIN_TOUCH_PX): string[] {
  const problems: string[] = [];
  for (const el of interactiveElements(root)) {
    // The kit's "Skip to content" link is parked off screen and only shows for a keyboard user who focuses it; it is
    // never a touch target. It is the one exemption, by exact class, so a new unsized link still fails.
    if (el.matches("a.wh-shell__skip")) continue;
    if (el instanceof HTMLInputElement && ["checkbox", "radio"].includes(el.type)) {
      // A native checkbox is tiny by design; its <label> is the target and is checked through the label's own box.
      const label = el.closest("label") ?? (el.id ? root.ownerDocument.querySelector(`label[for="${el.id}"]`) : null);
      if (label === null) problems.push(`checkbox/radio with no label to tap: ${describeEl(el)}`);
      else if ((declaredHeight(label) ?? 0) < min) problems.push(`label of a checkbox/radio under ${min}px: ${describeEl(label)}`);
      continue;
    }
    const h = declaredHeight(el);
    if (h === undefined) problems.push(`no height declared (cannot vouch for ${min}px): ${describeEl(el)}`);
    else if (h < min) problems.push(`${h}px < ${min}px: ${describeEl(el)}`);
  }
  return problems;
}

/**
 * One screen state, three oracles: no axe violation (WCAG 2.x A/AA + best practice), every control named, every
 * control at least 44px tall. Each is its own assertion so a failure says which rule broke and shows the markup.
 */
export async function expectFloorAccessible(root: Element): Promise<void> {
  installFloorStyles();
  const violations = await a11yViolations(root);
  expect(violations, describeViolations(violations)).toEqual([]);
  expect(await unnamedInteractive(root), "controls without an accessible name").toEqual([]);
  expect(smallTouchTargets(root), `touch targets under ${MIN_TOUCH_PX}px`).toEqual([]);
}
