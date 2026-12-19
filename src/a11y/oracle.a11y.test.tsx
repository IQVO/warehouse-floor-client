import { describe, expect, it, vi } from "vitest";
import {
  MIN_TOUCH_PX, a11yViolations, declaredHeight, installFloorStyles, interactiveElements, smallTouchTargets, toPx, unnamedInteractive,
} from "../test/a11y";

vi.setConfig({ testTimeout: 30_000 });

// A check that cannot fail proves nothing. These fragments are raw HTML (so the linter is not asked to bless them):
// each known-bad one must be reported by the oracle the screen tests rely on, each good one must pass.

function mount(html: string): HTMLElement {
  installFloorStyles();
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(host);
  return host;
}

async function withHost<T>(html: string, run: (host: HTMLElement) => T | Promise<T>): Promise<T> {
  const host = mount(html);
  try {
    return await run(host);
  } finally {
    host.remove();
  }
}

describe("the axe oracle reports known-bad fragments", () => {
  it.each([
    ["a button with no name", "<button type='button'></button>", "button-name"],
    ["an image with no alternative text", "<img src='x.png'>", "image-alt"],
    ["a form control with no label", "<input type='text'>", "label"],
    ["a link with no text", "<a href='/x'></a>", "link-name"],
    ["a select with no label", "<select><option>a</option></select>", "select-name"],
  ])("%s", async (_name, html, rule) => {
    const ids = await withHost(html, async (host) => (await a11yViolations(host)).map((v) => v.id));
    expect(ids).toContain(rule);
  });

  it("and passes the markup the screens use: a labelled input and a named button", async () => {
    const found = await withHost(
      "<label for='x'>Scan</label><input id='x' class='floor-input'><button type='button' class='floor-btn'>Go</button>",
      (host) => a11yViolations(host),
    );
    expect(found).toEqual([]);
  });
});

describe("rule: every interactive element has an accessible name", () => {
  it.each([
    ["a nameless button", "<button type='button'></button>"],
    ["a nameless link", "<a href='/x'></a>"],
    ["an unlabelled input", "<input type='text'>"],
    ["an unlabelled select", "<select><option>a</option></select>"],
    ["a div that acts as a button but has no name", "<div role='button' tabindex='0'></div>"],
    ["a nameless <summary>", "<details open><summary></summary><p>x</p></details>"],
  ])("flags %s", async (_name, html) => {
    const problems = await withHost(html, (host) => unnamedInteractive(host));
    expect(problems.length).toBeGreaterThan(0);
  });

  it("flags a focusable element no naming rule judges: a control this test cannot vouch for", async () => {
    const problems = await withHost("<div tabindex='0'>looks like text</div>", (host) => unnamedInteractive(host));
    expect(problems).toEqual(['not judged by any naming rule: <div tabindex="0">looks like text</div>']);
  });

  it("accepts a control named by its text, a <label>, aria-label or aria-labelledby", async () => {
    const problems = await withHost(
      `<button type='button'>Go</button>
       <a href='/x'>Next</a>
       <label for='a'>Name</label><input id='a'>
       <input aria-label='Plate'>
       <span id='t'>Seal</span><input aria-labelledby='t'>
       <details><summary>More</summary><input aria-label='hidden until opened'></details>`,
      (host) => unnamedInteractive(host),
    );
    expect(problems).toEqual([]);
  });

  it("does not count what the screen does not show (hidden, display:none, closed <details>)", async () => {
    const found = await withHost(
      `<button hidden></button><button style='display:none'></button><div aria-hidden='true'><button></button></div>
       <details><summary>More</summary><button></button></details>`,
      (host) => interactiveElements(host).map((e) => e.outerHTML),
    );
    expect(found).toEqual(["<summary>More</summary>"]);
  });
});

describe("rule: touch targets are at least 44px", () => {
  it("the floor is 44 CSS pixels", () => {
    expect(MIN_TOUCH_PX).toBe(44);
  });

  it.each([
    ["an inline style under 44px", "<button type='button' style='min-height: 43px'>Go</button>"],
    ["a 20px button", "<button type='button' style='height: 20px'>Go</button>"],
    ["a button nothing sizes", "<button type='button'>Go</button>"],
    ["a bare link", "<a href='/x'>Open</a>"],
    ["an unsized input", "<input aria-label='x'>"],
    ["a checkbox with no label to tap", "<input type='checkbox' aria-label='x'>"],
    ["a checkbox whose label is small", "<label><input type='checkbox'> tick</label>"],
    ["a size in tokens that is too small", "<button type='button' style='min-height: var(--wh-space-2)'>Go</button>"],
    ["another link in the skip link's place", "<a class='wh-shell__skip-not' href='#m'>Skip</a>"],
  ])("flags %s", async (_name, html) => {
    const problems = await withHost(html, (host) => smallTouchTargets(host));
    expect(problems.length).toBeGreaterThan(0);
  });

  it.each([
    ["a button at exactly 44px", "<button type='button' style='min-height: 44px'>Go</button>"],
    ["rem units (2.75rem = 44px)", "<button type='button' style='min-height: 2.75rem'>Go</button>"],
    ["a size from the design tokens", "<button type='button' style='min-height: var(--wh-space-8)'>Go</button>"],
    ["the app's own button, input, link and choice classes", "<button type='button' class='floor-btn'>Go</button><input class='floor-input' aria-label='x'><a class='floor-link' href='/x'>Open</a><label class='floor-choice'><input type='checkbox'> tick</label>"],
    ["the kit's skip link, which only shows on keyboard focus", "<a class='wh-shell__skip' href='#m'>Skip</a>"],
    ["a control inside a closed <details>", "<details><summary class='floor-btn'>More</summary><button type='button'>tiny</button></details>"],
  ])("accepts %s", async (_name, html) => {
    const problems = await withHost(html, (host) => smallTouchTargets(host));
    expect(problems).toEqual([]);
  });

  it("a taller minimum is a mutation of the rule, so the same 56px control fails at 57", async () => {
    const problems = await withHost("<button type='button' class='floor-btn'>Go</button>", (host) => smallTouchTargets(host, 57));
    expect(problems).toHaveLength(1);
  });

  it("every control class in floor.css guarantees the size the guide promises (56px; 72px for the primary action)", async () => {
    const heights = await withHost(
      `<button class='floor-btn'>a</button><button class='floor-btn floor-btn--primary floor-btn--xl'>b</button>
       <input class='floor-input'><input class='floor-scan__input'><a class='floor-link' href='/x'>c</a><label class='floor-choice'>d</label>
       <details class='floor-details'><summary>e</summary></details>`,
      (host) => [...host.querySelectorAll("button, input, a, label, summary")].map((e) => declaredHeight(e)),
    );
    expect(heights).toEqual([56, 72, 56, 56, 56, 56, 56]);
  });
});

describe("toPx", () => {
  const tokens = new Map([["--a", "var(--b)"], ["--b", "3rem"]]);
  it.each([
    ["56px", 56],
    ["3.5rem", 56],
    ["2em", 32],
    ["0", 0],
    ["var(--a)", 48],
    ["var(--missing, 10px)", 10],
  ])("%s -> %s", (value, px) => {
    expect(toPx(value, tokens)).toBe(px);
  });

  it.each(["auto", "calc(1px + 2px)", "var(--missing)", "50%", ""])("%j has no known size", (value) => {
    expect(toPx(value, tokens)).toBeUndefined();
  });

  it("stops on a loop of custom properties", () => {
    expect(toPx("var(--x)", new Map([["--x", "var(--x)"]]))).toBeUndefined();
  });
});
