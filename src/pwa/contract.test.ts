import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { precacheManifest } from "../../build/precacheManifest";
import {
  checkBudget, checkDist, checkIndexHtml, checkManifest, checkOffline, checkServiceWorker, expectedVersion, listDist, measure, pngSize,
  readStamp, referencedAssets, type Budget, type Dist,
} from "../../scripts/lib/pwaContract.mjs";

// The PWA contract of the BUILT output (scripts/check-pwa.mjs, CI job `build`). The fixture is a small dist/ stamped
// by the real build/precacheManifest.ts from the real public/sw.js, manifest and icons; each case breaks one rule and
// must name it, and the unbroken fixture must be clean (a check that cannot fail proves nothing).

const HTML = `<!doctype html><html lang="en"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" /><meta name="theme-color" content="#0b0f14" />
<link rel="manifest" href="/manifest.webmanifest" /><link rel="icon" type="image/png" sizes="192x192" href="/icons/icon-192.png" />
<title>Warehouse Floor</title><script type="module" crossorigin src="/assets/index-AAAA1111.js"></script>
<link rel="stylesheet" crossorigin href="/assets/index-BBBB2222.css"></head><body><div id="root"></div></body></html>`;

const BUDGET: Budget = { jsGzipBytes: 25000, largestJsGzipBytes: 25000, cssGzipBytes: 2000, shellGzipBytes: 30000, shellRawBytes: 60000, maxFiles: 8 };

let root: string;
let base: Map<string, Buffer>;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "floor-pwa-"));
  const dist = join(root, "dist");
  mkdirSync(join(dist, "assets"), { recursive: true });
  mkdirSync(join(dist, "icons"));
  writeFileSync(join(dist, "index.html"), HTML);
  // Incompressible-ish content so the gzip budgets below mean something.
  writeFileSync(join(dist, "assets", "index-AAAA1111.js"), Buffer.from(Array.from({ length: 6000 }, (_, i) => `v${(i * 2654435761) % 99991}`).join(",")));
  writeFileSync(join(dist, "assets", "index-BBBB2222.css"), ".a{color:red}\n".repeat(200));
  for (const f of ["manifest.webmanifest", "sw.js"]) copyFileSync(resolve("public", f), join(dist, f));
  for (const f of ["icon-192.png", "icon-512.png"]) copyFileSync(resolve("public/icons", f), join(dist, "icons", f));
  // The real stamp step, exactly as `vite build` runs it.
  const plugin = precacheManifest() as unknown as { configResolved(c: unknown): void; closeBundle(): void };
  plugin.configResolved({ build: { outDir: dist } });
  plugin.closeBundle();
  base = new Map(listDist(dist).map((p) => [p, readFileSync(join(dist, p))]));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The first 24 bytes of a PNG: signature, IHDR length and type, width, height (all pngSize reads). */
function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.write("IHDR", 12);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

/** A copy of the good dist/ with `change` applied. */
function build(change: (files: Map<string, Buffer>) => void = () => undefined): Dist {
  const files = new Map(base);
  change(files);
  return { files };
}
const text = (d: Dist, p: string) => (d.files.get(p) ?? Buffer.alloc(0)).toString("utf8");
const manifestOf = (d: Dist) => JSON.parse(text(d, "/manifest.webmanifest")) as Record<string, unknown> & { icons: Record<string, unknown>[] };
const withManifest = (edit: (m: ReturnType<typeof manifestOf>) => void) =>
  build((f) => {
    const m = JSON.parse((f.get("/manifest.webmanifest") ?? Buffer.alloc(0)).toString("utf8")) as ReturnType<typeof manifestOf>;
    edit(m);
    f.set("/manifest.webmanifest", Buffer.from(JSON.stringify(m)));
  });
const withHtml = (html: string) => build((f) => f.set("/index.html", Buffer.from(html)));
/** Re-stamps sw.js with an edited precache list (and the version the edited dist/ really has) the way a broken build could. */
function withStamp(edit: (list: string[]) => string[], files: (f: Map<string, Buffer>) => void = () => undefined) {
  const d = build(files);
  const sw = text(d, "/sw.js");
  const list = edit(readStamp(sw).precache ?? []);
  d.files.set("/sw.js", Buffer.from(sw.replace(/const PRECACHE = \[[^\]]*\];/, `const PRECACHE = ${JSON.stringify(list)};`).replace(/const CACHE_VERSION = "[^"]*";/, `const CACHE_VERSION = "${expectedVersion(d)}";`)));
  return d;
}
const swProblems = (d: Dist) => checkServiceWorker(text(d, "/sw.js"), text(d, "/index.html"), d);
const manifestProblems = (d: Dist) => checkManifest(manifestOf(d), d);
const htmlProblems = (d: Dist) => checkIndexHtml(text(d, "/index.html"), manifestOf(d), d);

describe("the good fixture", () => {
  it("is stamped by the real plugin and clean under every check", async () => {
    const d = build();
    expect(readStamp(text(d, "/sw.js")).precache).toEqual([
      "/", "/assets/index-AAAA1111.js", "/assets/index-BBBB2222.css", "/icons/icon-192.png", "/icons/icon-512.png", "/index.html", "/manifest.webmanifest",
    ]);
    expect(manifestProblems(d)).toEqual([]);
    expect(htmlProblems(d)).toEqual([]);
    expect(swProblems(d)).toEqual([]);
    expect(await checkOffline(text(d, "/sw.js"), d)).toEqual([]);
    expect(checkBudget(d, BUDGET)).toEqual([]);
  });

  it("checkDist on disk agrees, and reports the sizes it measured", async () => {
    const out = await checkDist(join(root, "dist"), BUDGET);
    expect(out.problems).toEqual([]);
    expect(out.measured?.all.count).toBe(6); // sw.js is not part of the shell it precaches
    expect(out.measured?.js.count).toBe(1);
    expect(out.measured?.css.count).toBe(1);
  });

  it("checkDist on disk reports a broken build: an icon deleted, an asset missing from the list, a budget exceeded", async () => {
    const bad = mkdtempSync(join(tmpdir(), "floor-pwa-bad-"));
    try {
      for (const [p, bytes] of base) {
        mkdirSync(join(bad, p, ".."), { recursive: true });
        if (p !== "/icons/icon-512.png") writeFileSync(join(bad, p), bytes);
      }
      const out = await checkDist(bad, { ...BUDGET, cssGzipBytes: 1 });
      expect(out.problems).toEqual([
        "manifest icon /icons/icon-512.png is not in dist/",
        "sw.js precache list names /icons/icon-512.png, which is not in dist/ (stale: install would fail and no worker would ever activate)",
        `sw.js CACHE_VERSION ${readStamp(text({ files: base }, "/sw.js")).version} does not match the content hash of dist/ (${expectedVersion({ files: new Map([...base].filter(([p]) => p !== "/icons/icon-512.png")) })}): a changed build would keep serving the old cache`,
        "sw.js install failed against dist/: install: /icons/icon-512.png is not in dist/",
        `CSS (gzip) is ${measure({ files: new Map([...base].filter(([p]) => p !== "/icons/icon-512.png")) }).css.gzip} B, over the budget of 1 B`,
      ]);
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }
  });

  it("checkDist says what to do when there is no build, or the manifest is not JSON", async () => {
    const empty = mkdtempSync(join(tmpdir(), "floor-pwa-empty-"));
    try {
      const none = await checkDist(empty, BUDGET);
      expect(none.problems).toEqual(["dist/index.html does not exist: run `npm run build` first", "dist/manifest.webmanifest does not exist: run `npm run build` first", "dist/sw.js does not exist: run `npm run build` first"]);
      writeFileSync(join(empty, "index.html"), HTML);
      writeFileSync(join(empty, "sw.js"), "");
      writeFileSync(join(empty, "manifest.webmanifest"), "{nope");
      expect((await checkDist(empty, BUDGET)).problems).toEqual(["manifest.webmanifest is not valid JSON"]);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe("manifest", () => {
  it.each(["name", "short_name", "start_url", "display", "theme_color", "background_color"])("needs %s", (key) => {
    expect(manifestProblems(withManifest((m) => delete m[key]))).toEqual([`manifest.${key} is missing or empty`]);
    expect(manifestProblems(withManifest((m) => (m[key] = "  ")))).toContain(`manifest.${key} is missing or empty`);
  });

  it("short_name fits a launcher label (12 characters)", () => {
    expect(manifestProblems(withManifest((m) => (m.short_name = "123456789012")))).toEqual([]);
    expect(manifestProblems(withManifest((m) => (m.short_name = "1234567890123")))).toEqual(['manifest.short_name "1234567890123" is longer than 12 characters: launchers truncate it']);
  });

  it.each(["standalone", "fullscreen", "minimal-ui"])("display %s opens without browser chrome", (display) => {
    expect(manifestProblems(withManifest((m) => (m.display = display)))).toEqual([]);
  });

  it("display browser is refused", () => {
    expect(manifestProblems(withManifest((m) => (m.display = "browser")))[0]).toMatch(/manifest\.display is "browser"/);
  });

  it.each(["red", "#12", "0b0f14", "#0b0f1"])("colour %s is not hex", (colour) => {
    expect(manifestProblems(withManifest((m) => (m.theme_color = colour)))).toEqual([`manifest.theme_color "${colour}" is not a hex colour`]);
    expect(manifestProblems(withManifest((m) => (m.background_color = colour)))).toEqual([`manifest.background_color "${colour}" is not a hex colour`]);
  });

  it.each(["#fff", "#0B0F14"])("colour %s is hex", (colour) => {
    expect(manifestProblems(withManifest((m) => (m.theme_color = colour)))).toEqual([]);
  });

  it("start_url is an absolute path inside the scope", () => {
    expect(manifestProblems(withManifest((m) => (m.start_url = "index.html")))).toEqual(['manifest.start_url "index.html" must be an absolute path on this origin', 'manifest.start_url "index.html" is outside scope "/"']);
    expect(manifestProblems(withManifest((m) => ((m.scope = "/app/"), (m.start_url = "/")))).join()).toContain('outside scope "/app/"');
    expect(manifestProblems(withManifest((m) => ((m.scope = "/app/"), (m.start_url = "/app/"))))).toEqual([]);
  });

  it.each([192, 512])("needs a %i icon", (size) => {
    const d = withManifest((m) => (m.icons = m.icons.filter((i) => i.sizes !== `${size}x${size}`)));
    expect(manifestProblems(d)).toEqual([`manifest.icons has no ${size}x${size} icon`]);
  });

  it.each([192, 512])("needs the %i icon to be maskable", (size) => {
    const d = withManifest((m) => m.icons.forEach((i) => i.sizes === `${size}x${size}` && (i.purpose = "any")));
    expect(manifestProblems(d)).toEqual([`manifest.icons has no maskable ${size}x${size} icon`]);
    expect(manifestProblems(withManifest((m) => m.icons.forEach((i) => i.sizes === `${size}x${size}` && delete i.purpose)))).toEqual([`manifest.icons has no maskable ${size}x${size} icon`]);
  });

  it("an icon file must exist in dist/", () => {
    const d = build((f) => f.delete("/icons/icon-512.png"));
    expect(manifestProblems(d)).toEqual(["manifest icon /icons/icon-512.png is not in dist/"]);
  });

  it("an icon file must be a PNG of the claimed size", () => {
    const swapped = build((f) => f.set("/icons/icon-512.png", f.get("/icons/icon-192.png") as Buffer));
    expect(manifestProblems(swapped)).toEqual(["manifest icon /icons/icon-512.png claims 512x512 but is 192x192"]);
    const notPng = build((f) => f.set("/icons/icon-192.png", Buffer.from("GIF89a....................................")));
    expect(manifestProblems(notPng)).toEqual(['manifest icon /icons/icon-192.png must be a PNG (type "image/png" and PNG bytes)']);
    const wrongType = withManifest((m) => m.icons.forEach((i) => (i.type = "image/jpeg")));
    expect(manifestProblems(wrongType)).toHaveLength(2);
  });

  it("start_url must start with a slash and begin with the scope (not merely contain or end with it)", () => {
    expect(manifestProblems(withManifest((m) => (m.start_url = "app/")))).toEqual(['manifest.start_url "app/" must be an absolute path on this origin', 'manifest.start_url "app/" is outside scope "/"']);
    expect(manifestProblems(withManifest((m) => ((m.scope = "/app/"), (m.start_url = "/x/app/"))))).toEqual(['manifest.start_url "/x/app/" is outside scope "/app/"']);
  });

  it("display is named in the refusal", () => {
    expect(manifestProblems(withManifest((m) => (m.display = "browser")))).toEqual(['manifest.display is "browser": an installed floor app opens without browser chrome (standalone, fullscreen, minimal-ui)']);
  });

  it("one icon entry may list several sizes; an entry without sizes is ignored; one maskable entry per size is enough", () => {
    const merged = withManifest((m) => {
      const [a, b] = m.icons as [Record<string, unknown>, Record<string, unknown>];
      m.icons = [{ ...a, sizes: "192x192 512x512", src: "/icons/icon-192.png" }, { src: "/x.png" }, { ...b, purpose: "any" }];
    });
    // the merged entry claims 512x512 for a 192 file: that one size problem, while both sizes are found and maskable
    expect(manifestProblems(merged)).toEqual(["manifest icon /icons/icon-192.png claims 512x512 but is 192x192"]);
    const mixed = withManifest((m) => (m.icons = [...m.icons, { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" }]));
    expect(manifestProblems(mixed)).toEqual([]);
  });

  it("an icon is judged on width AND height", () => {
    const tall = build((f) => f.set("/icons/icon-512.png", png(512, 100)));
    expect(manifestProblems(tall)).toEqual(["manifest icon /icons/icon-512.png claims 512x512 but is 512x100"]);
    const wide = build((f) => f.set("/icons/icon-512.png", png(100, 512)));
    expect(manifestProblems(wide)).toEqual(["manifest icon /icons/icon-512.png claims 512x512 but is 100x512"]);
  });

  it("a manifest with no icons list is refused for both sizes, not a crash", () => {
    expect(manifestProblems(withManifest((m) => delete (m as Record<string, unknown>).icons))).toEqual(["manifest.icons has no 192x192 icon", "manifest.icons has no 512x512 icon"]);
  });
});

describe("pngSize", () => {
  it("reads the IHDR of the shipped icons", () => {
    expect(pngSize(base.get("/icons/icon-192.png") as Buffer)).toEqual({ width: 192, height: 192 });
    expect(pngSize(base.get("/icons/icon-512.png") as Buffer)).toEqual({ width: 512, height: 512 });
  });
  it("reads exactly 24 bytes, and one wrong signature byte anywhere is not a PNG", () => {
    expect(pngSize(png(7, 9))).toEqual({ width: 7, height: 9 });
    for (let i = 0; i < 8; i++) {
      const broken = png(7, 9);
      broken[i] = (broken[i] ?? 0) ^ 0xff;
      expect(pngSize(broken)).toBeNull();
    }
  });
  it("is null for anything else, including a PNG signature that is cut short", () => {
    expect(pngSize(Buffer.from("not a png at all, not a png at all"))).toBeNull();
    expect(pngSize((base.get("/icons/icon-192.png") as Buffer).subarray(0, 23))).toBeNull();
    expect(pngSize(Buffer.alloc(0))).toBeNull();
  });
});

describe("index.html", () => {
  it("links the manifest, and the link must resolve", () => {
    expect(htmlProblems(withHtml(HTML.replace(/<link rel="manifest"[^>]*>/, "")))).toEqual(["index.html does not link the manifest"]);
    expect(htmlProblems(withHtml(HTML.replace("/manifest.webmanifest", "/app.webmanifest")))).toEqual(["index.html links /app.webmanifest, which is not in dist/"]);
  });
  it("carries a theme-color that equals the manifest's (any case)", () => {
    expect(htmlProblems(withHtml(HTML.replace(/<meta name="theme-color"[^>]*>/, "")))).toEqual(["index.html has no theme-color meta"]);
    expect(htmlProblems(withHtml(HTML.replace('content="#0b0f14"', 'content="#000000"')))).toEqual(["index.html theme-color #000000 differs from manifest.theme_color #0b0f14"]);
    expect(htmlProblems(withHtml(HTML.replace('content="#0b0f14"', 'content="#0B0F14"')))).toEqual([]);
  });
  it("has a viewport, a root to mount into, a title and a language", () => {
    expect(htmlProblems(withHtml(HTML.replace(/<meta name="viewport"[^>]*>/, "")))).toEqual(["index.html has no viewport meta"]);
    expect(htmlProblems(withHtml(HTML.replace('<div id="root"></div>', "")))).toEqual(['index.html has no <div id="root"> to mount into']);
    expect(htmlProblems(withHtml(HTML.replace("<title>Warehouse Floor</title>", "<title> </title>")))).toEqual(["index.html has no title"]);
    expect(htmlProblems(withHtml(HTML.replace('<html lang="en">', "<html>")))).toEqual(["index.html: <html> has no lang attribute"]);
  });
  it("attribute order, spacing and extra attributes do not matter", () => {
    const html = `<!doctype html><html data-x="1" lang = "en"><head><meta content="#0b0f14" name = "theme-color" /><meta content="width=device-width" name = "viewport">
      <link crossorigin rel = "manifest" href="/manifest.webmanifest"><title>Floor</title></head><body><div class="a" id = "root"></div></body></html>`;
    expect(htmlProblems(withHtml(html))).toEqual([]);
    expect(referencedAssets('<script defer type="module" src = "/a.js"></script><link crossorigin rel="stylesheet" href = "/b.css">')).toEqual(["/a.js", "/b.css"]);
    expect(htmlProblems(withHtml(html.replace("<title>Floor</title>", "<title>\n  Floor</title>")))).toEqual([]);
  });

  it("a manifest without a theme colour does not crash the comparison", () => {
    const d = withManifest((m) => delete m.theme_color);
    expect(htmlProblems(d)).toEqual([]);
  });

  it("referencedAssets lists what the page loads, local paths only", () => {
    expect(referencedAssets(HTML)).toEqual(["/manifest.webmanifest", "/icons/icon-192.png", "/assets/index-AAAA1111.js", "/assets/index-BBBB2222.css"]);
    expect(referencedAssets('<script src="//cdn.example/x.js"></script><link href="https://x.example/a.css"><script src="/a.js?v=1#x"></script>')).toEqual(["/a.js"]);
  });
});

describe("service worker precache", () => {
  it("lists every built file but the worker itself", () => {
    const d = withStamp((l) => l.filter((p) => p !== "/assets/index-AAAA1111.js"));
    expect(swProblems(d)).toEqual([
      "sw.js precache list is missing /assets/index-AAAA1111.js, which is in dist/ (offline it would not load)",
      "index.html loads /assets/index-AAAA1111.js, which sw.js does not precache",
    ]);
  });

  it("a hashed asset of a NEW build that the old list does not know is missing, and the old one is stale", () => {
    const d = build((f) => {
      f.set("/assets/index-CCCC3333.js", f.get("/assets/index-AAAA1111.js") as Buffer);
      f.delete("/assets/index-AAAA1111.js");
    });
    const problems = swProblems(d);
    expect(problems).toContain("sw.js precache list is missing /assets/index-CCCC3333.js, which is in dist/ (offline it would not load)");
    expect(problems.some((p) => p.startsWith("sw.js precache list names /assets/index-AAAA1111.js, which is not in dist/"))).toBe(true);
  });

  it.each(["/", "/index.html", "/manifest.webmanifest"])("must list %s", (required) => {
    const d = withStamp((l) => l.filter((p) => p !== required));
    expect(swProblems(d)).toContain(`sw.js precache list is missing ${required}`);
  });

  it("no stale entry, no duplicate, no API path, no self-precache", () => {
    expect(swProblems(withStamp((l) => [...l, "/assets/old-DEAD.js"]))).toEqual(["sw.js precache list names /assets/old-DEAD.js, which is not in dist/ (stale: install would fail and no worker would ever activate)"]);
    expect(swProblems(withStamp((l) => [...l, "/index.html"]))).toEqual(["sw.js precache list has duplicate entries"]);
    expect(swProblems(withStamp((l) => [...l, "/api/fulfillment-execution/queues/PICK/depth"]))).toEqual([
      "sw.js precache list names /api/fulfillment-execution/queues/PICK/depth, which is not in dist/ (stale: install would fail and no worker would ever activate)",
      "sw.js precache list contains the API path /api/fulfillment-execution/queues/PICK/depth: API answers are never cached",
    ]);
    expect(swProblems(withStamp((l) => [...l, "/sw.js"], (f) => f.set("/sw.js", f.get("/sw.js") as Buffer)))).toContain("sw.js precaches itself");
  });

  it("the stamp step must have run", () => {
    const d = build((f) => f.set("/sw.js", Buffer.from(text({ files: base }, "/sw.js").replace(/const PRECACHE = \[[^\]]*\];/, "const PRECACHE = __PRECACHE__;"))));
    expect(swProblems(d)).toEqual(["sw.js still has its __PRECACHE__/__CACHE_VERSION__ placeholders: the stamp step did not run", "sw.js has no readable `const PRECACHE = [...]` list"]);
    const noVersion = build((f) => f.set("/sw.js", Buffer.from(text({ files: base }, "/sw.js").replace(/const CACHE_VERSION = "[^"]*";/, 'const CACHE_VERSION = "__CACHE_VERSION__";'))));
    expect(swProblems(noVersion)[0]).toMatch(/placeholders/);
  });

  it("CACHE_VERSION is the content hash: changed bytes with an unchanged version are caught", () => {
    expect(readStamp(text(build(), "/sw.js")).version).toBe(expectedVersion(build()));
    const edited = build((f) => f.set("/assets/index-BBBB2222.css", Buffer.from(".a{color:blue}")));
    expect(swProblems(edited)).toEqual([`sw.js CACHE_VERSION ${expectedVersion(build())} does not match the content hash of dist/ (${expectedVersion(edited)}): a changed build would keep serving the old cache`]);
    const empty = build((f) => f.set("/sw.js", Buffer.from(text({ files: base }, "/sw.js").replace(/const CACHE_VERSION = "[^"]*";/, 'const CACHE_VERSION = "";'))));
    expect(swProblems(empty)).toEqual(["sw.js has no CACHE_VERSION"]);
    const missing = build((f) => f.set("/sw.js", Buffer.from(text({ files: base }, "/sw.js").replace(/const CACHE_VERSION = "[^"]*";/, ""))));
    expect(swProblems(missing)).toEqual(["sw.js has no CACHE_VERSION"]);
  });

  it("the version depends on every shell file name and byte, never on sw.js itself", () => {
    const v = expectedVersion(build());
    expect(expectedVersion(build((f) => f.set("/sw.js", Buffer.from("changed"))))).toBe(v);
    expect(expectedVersion(build((f) => f.set("/icons/icon-192.png", Buffer.from("x"))))).not.toBe(v);
    expect(expectedVersion(build((f) => f.set("/extra.txt", Buffer.from(""))))).not.toBe(v);
  });

  it("the version does not depend on the order the files were listed in", () => {
    const reversed = build((f) => {
      const entries = [...f].reverse();
      f.clear();
      for (const [k, v] of entries) f.set(k, v);
    });
    expect(expectedVersion(reversed)).toBe(expectedVersion(build()));
  });

  it("readStamp is null for a list that is not JSON", () => {
    expect(readStamp("const PRECACHE = [oops];")).toEqual({ precache: null, version: null });
    expect(readStamp("nothing here")).toEqual({ precache: null, version: null });
  });
});

describe("offline", () => {
  const SW = () => text(build(), "/sw.js");

  it("every navigation answers the cached index.html while the network is down", async () => {
    expect(await checkOffline(SW(), build())).toEqual([]);
  });

  it("a worker with no offline navigation fallback is caught", async () => {
    const sw = SW().replace('cache.match("/index.html")', 'cache.match("/missing.html")');
    const problems = await checkOffline(sw, build());
    expect(problems).toHaveLength(4);
    expect(problems[0]).toBe("offline navigation to / does not answer the cached index.html");
  });

  it("a worker that never serves a hashed asset from the cache is caught", async () => {
    const sw = SW().replace("if (SHELL.has(url.pathname)) {", "if (false) {");
    expect(await checkOffline(sw, build())).toEqual(["offline, the hashed asset /assets/index-AAAA1111.js is not served from the cache"]);
  });

  it("a worker that handles the API or a command is caught", async () => {
    // Even with an API path in its list (a bad build), the worker must refuse to serve it.
    expect(await checkOffline(SW().replace('if (url.pathname.startsWith("/api/")) return;', ""), build())).toEqual(["sw.js intercepts a GET under /api/"]);
    expect(await checkOffline(SW().replace('if (request.method !== "GET") return;', ""), build())).toEqual(["sw.js intercepts a command (POST)"]);
    expect(await checkOffline(SW().replace("if (url.origin !== self.location.origin) return;", ""), build())).toEqual(["sw.js intercepts a cross-origin GET"]);
  });

  it("a built asset that the worker does not precache is not served offline", async () => {
    const d = withStamp((l) => l.filter((p) => p !== "/assets/index-AAAA1111.js"));
    expect(await checkOffline(text(d, "/sw.js"), d)).toEqual(["offline, the hashed asset /assets/index-AAAA1111.js is not served from the cache"]);
  });

  it("an install that cannot fetch a listed file fails loudly", async () => {
    const d = withStamp((l) => [...l, "/assets/old-DEAD.js"]);
    expect(await checkOffline(text(d, "/sw.js"), d)).toEqual(["sw.js install failed against dist/: install: /assets/old-DEAD.js is not in dist/"]);
  });

  it("an install that caches nothing is caught", async () => {
    const sw = SW().replace(/const PRECACHE = \[[^\]]*\];/, "const PRECACHE = [];");
    const problems = await checkOffline(sw, build());
    expect(problems[0]).toBe("sw.js install cached nothing");
  });
});

describe("bundle budget", () => {
  const big = (n: number) => (f: Map<string, Buffer>) => f.set("/assets/index-AAAA1111.js", Buffer.from(Array.from({ length: n }, (_, i) => `v${(i * 2654435761) % 99991}`).join(",")));

  it("measures js, css and the whole shell, without sw.js", () => {
    const m = measure(build());
    expect(m.js.count).toBe(1);
    expect(m.css.count).toBe(1);
    expect(m.all.count).toBe(6);
    expect(m.all.raw).toBe([...base].filter(([p]) => p !== "/sw.js").reduce((n, [, b]) => n + b.length, 0));
    expect(m.all.gzip).toBeGreaterThan(m.js.gzip);
    expect(m.js.largestGzip).toBe(m.js.gzip);
  });

  it.each([
    ["jsGzipBytes", "JavaScript (gzip)"],
    ["largestJsGzipBytes", "largest JavaScript file (gzip)"],
    ["cssGzipBytes", "CSS (gzip)"],
    ["shellGzipBytes", "the whole precached shell (gzip)"],
    ["shellRawBytes", "the whole precached shell (raw)"],
    ["maxFiles", "number of precached files"],
  ] as const)("%s is enforced, and exactly at the limit still passes", (key, what) => {
    const d = build();
    const m = measure(d);
    const actual = { jsGzipBytes: m.js.gzip, largestJsGzipBytes: m.js.largestGzip, cssGzipBytes: m.css.gzip, shellGzipBytes: m.all.gzip, shellRawBytes: m.all.raw, maxFiles: m.all.count }[key];
    const loose: Budget = { jsGzipBytes: 1e9, largestJsGzipBytes: 1e9, cssGzipBytes: 1e9, shellGzipBytes: 1e9, shellRawBytes: 1e9, maxFiles: 1e9 };
    expect(checkBudget(d, { ...loose, [key]: actual })).toEqual([]);
    expect(checkBudget(d, { ...loose, [key]: actual - 1 })).toEqual([`${what} is ${actual} B, over the budget of ${actual - 1} B`]);
  });

  it("a bundle that grows past the budget is caught", () => {
    expect(checkBudget(build(big(20000)), BUDGET).length).toBeGreaterThan(0);
  });

  it("a budget with a missing limit is itself a problem", () => {
    expect(checkBudget(build(), {})).toHaveLength(6);
    expect(checkBudget(build(), {})).toContain("bundle budget has no limit for CSS (gzip)");
    expect(checkBudget(build(), { ...BUDGET, maxFiles: undefined })).toEqual(["bundle budget has no limit for number of precached files"]);
  });

  it("every source map is listed", () => {
    const d = build((f) => (f.set("/a.js.map", Buffer.from("{}")), f.set("/b.js.map", Buffer.from("{}"))));
    expect(checkBudget(d, BUDGET)).toEqual(["source maps ship in dist/: /a.js.map, /b.js.map"]);
  });

  it("source maps in dist/ are refused", () => {
    const d = build((f) => f.set("/assets/index-AAAA1111.js.map", Buffer.from("{}")));
    expect(checkBudget(d, BUDGET)).toEqual(["source maps ship in dist/: /assets/index-AAAA1111.js.map"]);
  });
});
