export interface Dist {
  files: Map<string, Buffer>;
}
export interface Budget {
  jsGzipBytes?: number;
  largestJsGzipBytes?: number;
  cssGzipBytes?: number;
  shellGzipBytes?: number;
  shellRawBytes?: number;
  maxFiles?: number;
}
export interface Size {
  raw: number;
  gzip: number;
  count: number;
  largestGzip: number;
}
export interface Measured {
  js: Size;
  css: Size;
  all: Size;
}
export function listDist(dir: string): string[];
export function pngSize(bytes: Buffer): { width: number; height: number } | null;
export function checkManifest(manifest: Record<string, unknown>, dist: Dist): string[];
export function checkIndexHtml(html: string, manifest: Record<string, unknown>, dist: Dist): string[];
export function referencedAssets(html: string): string[];
export function readStamp(sw: string): { precache: string[] | null; version: string | null };
export function expectedVersion(dist: Dist): string;
export function checkServiceWorker(sw: string, html: string, dist: Dist): string[];
export function checkOffline(sw: string, dist: Dist): Promise<string[]>;
export function measure(dist: Dist): Measured;
export function checkBudget(dist: Dist, budget: Budget): string[];
export function checkDist(distDir: string, budget: Budget): Promise<{ problems: string[]; measured: Measured | null }>;
