// Contract of the BUILT output (dist/), checked by scripts/check-pwa.mjs in the ci.yml `build` job and pinned by
// src/pwa/contract.test.ts against fixtures that break each rule. The sources can be right and the artifact wrong:
// the hashed asset names, the stamped service worker and the manifest only exist after `vite build`.
//
// Pure functions: each takes what it reads and returns a list of problems (empty = fine). No process.exit here.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { runInNewContext } from "node:vm";
import { gzipSync } from "node:zlib";

const ORIGIN = "https://floor.example";
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const DISPLAYS = ["standalone", "fullscreen", "minimal-ui"];

/** Every file under `dir` as "/relative/posix/path", sorted (the same order build/precacheManifest.ts hashes). */
export function listDist(dir) {
  const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
  return walk(dir).map((f) => "/" + relative(dir, f).split(sep).join("/")).sort();
}

/** Width and height from the IHDR chunk of a PNG, or null when the bytes are not a PNG. */
export function pngSize(bytes) {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || signature.some((b, i) => bytes[i] !== b)) return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** The web app manifest: installable (name, start_url, display, icons), themed, with 192 and 512 maskable icons that exist. */
export function checkManifest(manifest, dist) {
  const problems = [];
  const text = (key) => typeof manifest[key] === "string" && manifest[key].trim() !== "";
  for (const key of ["name", "short_name", "start_url", "display", "theme_color", "background_color"]) {
    if (!text(key)) problems.push(`manifest.${key} is missing or empty`);
  }
  if (text("short_name") && manifest.short_name.length > 12) problems.push(`manifest.short_name "${manifest.short_name}" is longer than 12 characters: launchers truncate it`);
  if (text("display") && !DISPLAYS.includes(manifest.display)) problems.push(`manifest.display is "${manifest.display}": an installed floor app opens without browser chrome (${DISPLAYS.join(", ")})`);
  for (const key of ["theme_color", "background_color"]) {
    if (text(key) && !HEX_COLOR.test(manifest[key])) problems.push(`manifest.${key} "${manifest[key]}" is not a hex colour`);
  }
  if (text("start_url") && !manifest.start_url.startsWith("/")) problems.push(`manifest.start_url "${manifest.start_url}" must be an absolute path on this origin`);
  if (text("start_url") && text("scope") && !manifest.start_url.startsWith(manifest.scope)) problems.push(`manifest.start_url "${manifest.start_url}" is outside scope "${manifest.scope}"`);

  const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
  for (const size of [192, 512]) {
    const wanted = `${size}x${size}`;
    const entries = icons.filter((i) => typeof i?.sizes === "string" && i.sizes.split(/\s+/).includes(wanted));
    if (entries.length === 0) {
      problems.push(`manifest.icons has no ${wanted} icon`);
      continue;
    }
    if (!entries.some((i) => String(i.purpose ?? "").split(/\s+/).includes("maskable"))) problems.push(`manifest.icons has no maskable ${wanted} icon`);
    for (const icon of entries) {
      const file = dist.files.get(String(icon.src));
      if (file === undefined) {
        problems.push(`manifest icon ${icon.src} is not in dist/`);
        continue;
      }
      const real = pngSize(file);
      if (icon.type !== "image/png" || real === null) problems.push(`manifest icon ${icon.src} must be a PNG (type "image/png" and PNG bytes)`);
      else if (real.width !== size || real.height !== size) problems.push(`manifest icon ${icon.src} claims ${wanted} but is ${real.width}x${real.height}`);
    }
  }
  return problems;
}

/** index.html: the document the shell boots from. It must wire the manifest and agree with it. */
export function checkIndexHtml(html, manifest, dist) {
  const problems = [];
  const tag = (re) => re.exec(html)?.[0] ?? "";
  const attr = (t, name) => new RegExp(`${name}\\s*=\\s*["']([^"']*)["']`).exec(t)?.[1];
  if (!/<html[^>]*\blang\s*=\s*["'][a-z]/i.test(html)) problems.push('index.html: <html> has no lang attribute');
  const link = tag(/<link[^>]*rel\s*=\s*["']manifest["'][^>]*>/i);
  if (link === "") problems.push("index.html does not link the manifest");
  else if (!dist.files.has(attr(link, "href") ?? "")) problems.push(`index.html links ${attr(link, "href")}, which is not in dist/`);
  const theme = attr(tag(/<meta[^>]*name\s*=\s*["']theme-color["'][^>]*>/i), "content");
  if (theme === undefined) problems.push("index.html has no theme-color meta");
  else if (typeof manifest.theme_color === "string" && theme.toLowerCase() !== manifest.theme_color.toLowerCase()) problems.push(`index.html theme-color ${theme} differs from manifest.theme_color ${manifest.theme_color}`);
  if (!/<meta[^>]*name\s*=\s*["']viewport["']/i.test(html)) problems.push("index.html has no viewport meta");
  if (!/<div[^>]*\bid\s*=\s*["']root["']/i.test(html)) problems.push('index.html has no <div id="root"> to mount into');
  if (!/<title>\s*[^<\s]/i.test(html)) problems.push("index.html has no title");
  return problems;
}

/** The files index.html loads (scripts, stylesheets, icons): they must be precached or the offline shell is blank. */
export function referencedAssets(html) {
  return [...html.matchAll(/<(?:script|link)\b[^>]*?(?:src|href)\s*=\s*["'](\/[^"']*)["']/gi)].map((m) => m[1].split(/[?#]/)[0]).filter((p) => !p.startsWith("//"));
}

/** The values stamped into sw.js, or null for a part that is not stamped. */
export function readStamp(sw) {
  const list = /const PRECACHE = (\[[^\]]*\]);/.exec(sw)?.[1];
  let precache = null;
  try {
    precache = list === undefined ? null : JSON.parse(list);
  } catch {
    precache = null;
  }
  return { precache, version: /const CACHE_VERSION = "([^"]*)";/.exec(sw)?.[1] ?? null };
}

/** What build/precacheManifest.ts computes: sha256 over every shell file name and content, first 12 hex digits. */
export function expectedVersion(dist) {
  const hash = createHash("sha256");
  for (const f of [...dist.files.keys()].filter((p) => p !== "/sw.js").sort()) hash.update(f).update(dist.files.get(f));
  return hash.digest("hex").slice(0, 12);
}

/** The stamped service worker: its precache list is exactly the shell (every built file, nothing stale) and its version follows the bytes. */
export function checkServiceWorker(sw, html, dist) {
  const problems = [];
  if (sw.includes("__PRECACHE__") || sw.includes("__CACHE_VERSION__")) problems.push("sw.js still has its __PRECACHE__/__CACHE_VERSION__ placeholders: the stamp step did not run");
  const { precache, version } = readStamp(sw);
  if (precache === null) return [...problems, "sw.js has no readable `const PRECACHE = [...]` list"];
  const shell = [...dist.files.keys()].filter((p) => p !== "/sw.js");
  const listed = new Set(precache);
  if (listed.size !== precache.length) problems.push("sw.js precache list has duplicate entries");
  for (const required of ["/", "/index.html", "/manifest.webmanifest"]) if (!listed.has(required)) problems.push(`sw.js precache list is missing ${required}`);
  for (const f of shell) if (!listed.has(f)) problems.push(`sw.js precache list is missing ${f}, which is in dist/ (offline it would not load)`);
  for (const p of precache) {
    if (p === "/") continue;
    if (!dist.files.has(p)) problems.push(`sw.js precache list names ${p}, which is not in dist/ (stale: install would fail and no worker would ever activate)`);
    if (p.startsWith("/api/")) problems.push(`sw.js precache list contains the API path ${p}: API answers are never cached`);
    if (p === "/sw.js") problems.push("sw.js precaches itself");
  }
  for (const p of referencedAssets(html)) if (!listed.has(p)) problems.push(`index.html loads ${p}, which sw.js does not precache`);
  if (version === null || version === "") problems.push("sw.js has no CACHE_VERSION");
  else if (version !== expectedVersion(dist)) problems.push(`sw.js CACHE_VERSION ${version} does not match the content hash of dist/ (${expectedVersion(dist)}): a changed build would keep serving the old cache`);
  return problems;
}

/** Loads a worker source into a sandbox with a fake Cache API filled from dist/ and a network that can be switched off. */
function loadWorker(sw, dist) {
  const handlers = {};
  const stored = new Map();
  const net = { online: true };
  const cache = {
    addAll: async (requests) => {
      for (const r of requests) {
        const path = new URL(r.url).pathname;
        const body = path === "/" ? dist.files.get("/index.html") : dist.files.get(path);
        if (body === undefined) throw new TypeError(`install: ${path} is not in dist/`);
        stored.set(path, body);
      }
    },
    match: async (request) => {
      const body = stored.get(typeof request === "string" ? request : new URL(request.url).pathname);
      return body === undefined ? undefined : new Response(body);
    },
  };
  class ScopedRequest extends Request {
    constructor(input, init) {
      super(new URL(input, ORIGIN).href, init);
    }
  }
  const self = { addEventListener: (type, h) => (handlers[type] = h), location: { origin: ORIGIN }, skipWaiting: async () => undefined, clients: { claim: async () => undefined } };
  const caches = { open: async () => cache, keys: async () => [], delete: async () => true };
  const fetch = async () => {
    if (!net.online) throw new TypeError("offline");
    return new Response("from-network");
  };
  runInNewContext(sw, { self, caches, fetch, Request: ScopedRequest, Response, URL, Promise, Set });
  const install = async () => {
    let installed;
    handlers.install?.({ waitUntil: (p) => (installed = p) });
    await installed;
  };
  const respond = (url, init = {}) => {
    let answered;
    handlers.fetch?.({ request: { method: init.method ?? "GET", url, mode: init.mode ?? "cors" }, respondWith: (p) => (answered = p) });
    return answered;
  };
  return { stored, net, install, respond };
}

/**
 * Runs the built worker against a fake Cache API filled from dist/: install must fetch exactly the list, offline
 * navigation to any address must answer the cached index.html and a hashed asset must come from the cache. The
 * API and commands must stay untouched EVEN IF a bad build listed them (a second worker is loaded with a poisoned list).
 */
export async function checkOffline(sw, dist) {
  const problems = [];
  const worker = loadWorker(sw, dist);
  try {
    await worker.install();
  } catch (error) {
    return [`sw.js install failed against dist/: ${error.message}`];
  }
  if (worker.stored.size === 0) problems.push("sw.js install cached nothing");

  worker.net.online = false;
  const index = dist.files.get("/index.html")?.toString();
  for (const path of ["/", "/task", "/receiving/rcpt-1", "/yard/gate"]) {
    const response = await Promise.resolve(worker.respond(`${ORIGIN}${path}`, { mode: "navigate" })).catch(() => undefined);
    if ((await response?.text()) !== index) problems.push(`offline navigation to ${path} does not answer the cached index.html`);
  }
  const asset = [...dist.files.keys()].find((p) => p.startsWith("/assets/"));
  if (asset !== undefined && (await Promise.resolve(worker.respond(`${ORIGIN}${asset}`)).catch(() => undefined)) === undefined) {
    problems.push(`offline, the hashed asset ${asset} is not served from the cache`);
  }

  const api = "/api/fulfillment-execution/queues/PICK/depth";
  const poisoned = loadWorker(sw.replace("const PRECACHE = [", `const PRECACHE = ["${api}", "/index.html", `), { files: new Map([...dist.files, [api, Buffer.from("{}")]]) });
  await poisoned.install();
  if (poisoned.respond(`${ORIGIN}${api}`) !== undefined) problems.push("sw.js intercepts a GET under /api/");
  if (poisoned.respond(`${ORIGIN}/index.html`, { method: "POST" }) !== undefined) problems.push("sw.js intercepts a command (POST)");
  if (poisoned.respond("https://elsewhere.example/index.html") !== undefined) problems.push("sw.js intercepts a cross-origin GET");
  return problems;
}

/** Sizes of the shell the worker downloads on install (bytes as shipped, gzip as served by nginx) against scripts/bundle-budget.json. */
export function measure(dist) {
  const size = (pred) => {
    const picked = [...dist.files].filter(([p]) => p !== "/sw.js" && pred(p));
    return {
      raw: picked.reduce((n, [, b]) => n + b.length, 0),
      gzip: picked.reduce((n, [, b]) => n + gzipSync(b).length, 0),
      count: picked.length,
      largestGzip: picked.reduce((n, [, b]) => Math.max(n, gzipSync(b).length), 0),
    };
  };
  return { js: size((p) => p.endsWith(".js")), css: size((p) => p.endsWith(".css")), all: size(() => true) };
}

export function checkBudget(dist, budget) {
  const problems = [];
  const m = measure(dist);
  const limit = (what, actual, max) => {
    if (typeof max !== "number") problems.push(`bundle budget has no limit for ${what}`);
    else if (actual > max) problems.push(`${what} is ${actual} B, over the budget of ${max} B`);
  };
  limit("JavaScript (gzip)", m.js.gzip, budget.jsGzipBytes);
  limit("largest JavaScript file (gzip)", m.js.largestGzip, budget.largestJsGzipBytes);
  limit("CSS (gzip)", m.css.gzip, budget.cssGzipBytes);
  limit("the whole precached shell (gzip)", m.all.gzip, budget.shellGzipBytes);
  limit("the whole precached shell (raw)", m.all.raw, budget.shellRawBytes);
  limit("number of precached files", m.all.count, budget.maxFiles);
  const maps = [...dist.files.keys()].filter((p) => p.endsWith(".map"));
  if (maps.length > 0) problems.push(`source maps ship in dist/: ${maps.join(", ")}`);
  return problems;
}

/** Everything above over a dist/ directory on disk. */
export async function checkDist(distDir, budget) {
  const files = new Map(listDist(distDir).map((p) => [p, readFileSync(join(distDir, p))]));
  const dist = { files };
  const need = (p) => files.get(p)?.toString("utf8");
  const missing = ["/index.html", "/manifest.webmanifest", "/sw.js"].filter((p) => !files.has(p));
  if (missing.length > 0) return { problems: missing.map((p) => `dist${p} does not exist: run \`npm run build\` first`), measured: null };
  let manifest;
  try {
    manifest = JSON.parse(need("/manifest.webmanifest"));
  } catch {
    return { problems: ["manifest.webmanifest is not valid JSON"], measured: null };
  }
  const html = need("/index.html");
  const sw = need("/sw.js");
  const problems = [
    ...checkManifest(manifest, dist),
    ...checkIndexHtml(html, manifest, dist),
    ...checkServiceWorker(sw, html, dist),
    ...(await checkOffline(sw, dist)),
    ...checkBudget(dist, budget),
  ];
  return { problems, measured: measure(dist) };
}
