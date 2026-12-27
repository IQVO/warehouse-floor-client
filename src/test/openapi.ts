import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import Ajv, { type ValidateFunction } from "ajv";
import { parse } from "yaml";

/**
 * Support for the API contract tests: loads a producer's OpenAPI document (3.0.x or 3.1.x) and judges one request of this
 * client against it. A request is judged on what the producer publishes, not on what this client believes:
 *   - the route exists (method + path template; a literal segment wins over a `{param}`),
 *   - every query parameter is declared, required ones are present, values fit their schema,
 *   - the JSON body fits the request schema (unknown fields are refused where the spec closes the object with
 *     `additionalProperties: false`, as inbound-receiving and equipment-management do; fulfillment-execution and yard-management leave theirs open),
 *   - there is a body exactly when the operation has a request body,
 *   - every header the operation requires is sent, with a value that fits its schema (Idempotency-Key: 1-128 printable ASCII).
 * Where the specs live: `FLOOR_SPEC_DIR` (default: the parent directory, beside this repo), laid out as
 * `<dir>/<service>/apis/openapi.yaml` like the producers' repos. CI checks the three producers out beside this repo.
 */

export type Json = Record<string, unknown>;
export interface Spec {
  doc: Json;
}
export interface Operation {
  template: string;
  method: string;
  op: Json;
  parameters: Json[];
}

export const SERVICES = ["fulfillment-execution", "inbound-receiving", "yard-management", "equipment-management", "inventory-storage"] as const;
export type Service = (typeof SERVICES)[number];

/** Specs CI does not check out yet (ci.yml `api-contract`): judged where present, skipped there even when required. */
export const NOT_YET_IN_CI: readonly Service[] = ["inventory-storage"];

export function specDir(env: Record<string, string | undefined> = process.env): string {
  return resolve(env.FLOOR_SPEC_DIR ?? "..");
}

export function specPath(service: string, dir: string = specDir()): string {
  return resolve(dir, service, "apis", "openapi.yaml");
}

/** The specs that are present. In CI (`FLOOR_CONTRACT_REQUIRED=1`) a missing one is an error, never a silent skip. */
export function availableSpecs(dir: string = specDir()): Service[] {
  return SERVICES.filter((s) => existsSync(specPath(s, dir)));
}

const loaded = new Map<string, Spec>();
/** Parsed once per file: the documents are 3-4k lines and every case reads one. */
export function loadSpec(service: string, dir: string = specDir()): Spec {
  const file = specPath(service, dir);
  let spec = loaded.get(file);
  if (spec === undefined) {
    spec = { doc: parse(readFileSync(file, "utf8")) as Json };
    loaded.set(file, spec);
  }
  return spec;
}

/** Follows a local `$ref` ("#/components/parameters/X") to the object it names. */
export function deref<T = Json>(spec: Spec, node: unknown): T {
  let current = node as Json;
  for (let hops = 0; hops < 10 && typeof current?.$ref === "string"; hops++) {
    const path = current.$ref.replace(/^#\//, "").split("/");
    current = path.reduce<unknown>((acc, k) => (acc as Json)?.[k.replace(/~1/g, "/").replace(/~0/g, "~")], spec.doc) as Json;
  }
  return current as T;
}

const METHODS = ["get", "post", "put", "patch", "delete"];

/** The operation for `method` + `path` ("/receipts/r-1/scans", without the Kong prefix and without a query), or undefined. */
export function findOperation(spec: Spec, method: string, path: string): Operation | undefined {
  const segments = path.split("/");
  const candidates: { template: string; params: number }[] = [];
  for (const template of Object.keys((spec.doc.paths ?? {}) as Json)) {
    const parts = template.split("/");
    if (parts.length !== segments.length) continue;
    const fits = parts.every((p, i) => (p.startsWith("{") && p.endsWith("}") ? (segments[i] ?? "") !== "" : p === segments[i]));
    if (fits) candidates.push({ template, params: parts.filter((p) => p.startsWith("{")).length });
  }
  candidates.sort((a, b) => a.params - b.params);
  for (const { template } of candidates) {
    const item = (spec.doc.paths as Json)[template] as Json;
    const lower = method.toLowerCase();
    if (!METHODS.includes(lower) || item[lower] === undefined) continue;
    const op = item[lower] as Json;
    const parameters = [...((item.parameters as unknown[]) ?? []), ...((op.parameters as unknown[]) ?? [])].map((p) => deref(spec, p));
    return { template, method: method.toUpperCase(), op, parameters };
  }
  return undefined;
}

const compiled = new WeakMap<object, { exact?: ValidateFunction; coerced?: ValidateFunction }>();
function compile(spec: Spec, schema: unknown, coerce: boolean): ValidateFunction {
  // Compiled once per schema object of a loaded document (compiling is the slow part).
  const key = typeof schema === "object" && schema !== null ? schema : spec.doc;
  const slot = compiled.get(key) ?? {};
  compiled.set(key, slot);
  const name = coerce ? "coerced" : "exact";
  // `components` rides along so a `$ref: '#/components/schemas/X'` inside the fragment resolves.
  slot[name] ??= new Ajv({ strict: false, allErrors: true, validateFormats: false, coerceTypes: coerce }).compile({ ...(deref(spec, schema) as Json), components: spec.doc.components });
  return slot[name];
}

function validateAgainst(spec: Spec, schema: unknown, value: unknown, coerce = false): string[] {
  const validate = compile(spec, schema, coerce);
  return validate(value) ? [] : (validate.errors ?? []).map((e) => `${e.instancePath || "(value)"} ${e.message ?? "is invalid"}${e.params && Object.keys(e.params).length > 0 ? ` ${JSON.stringify(e.params)}` : ""}`);
}

export function validateSchema(spec: Spec, schema: unknown, value: unknown): string[] {
  return validateAgainst(spec, schema, value);
}

export interface SentRequest {
  method: string;
  /** Path as sent, below the service's Kong prefix, with the query string (e.g. "/receipts?state=Open&limit=50"). */
  url: string;
  headers: Headers;
  body: string | undefined;
}

/** Problems with one request, as readable lines; empty when the producer's spec accepts it. */
export function judgeRequest(spec: Spec, req: SentRequest): string[] {
  const [path = "", query = ""] = req.url.split("?");
  const found = findOperation(spec, req.method, path);
  if (found === undefined) return [`${req.method} ${path} is not an operation of the spec`];
  const where = `${req.method} ${found.template}`;
  const problems: string[] = [];

  const queryParams = new URLSearchParams(query);
  const declared = found.parameters.filter((p) => p.in === "query");
  for (const name of new Set(queryParams.keys())) if (!declared.some((p) => p.name === name)) problems.push(`${where}: query parameter "${name}" is not declared (the service answers 400 unknown-query-parameter)`);
  for (const p of declared) {
    const values = queryParams.getAll(String(p.name));
    if (p.required === true && values.length === 0) problems.push(`${where}: required query parameter "${String(p.name)}" is missing`);
    if (values.length > 1) problems.push(`${where}: query parameter "${String(p.name)}" is repeated`);
    for (const v of values) for (const e of validateAgainst(spec, p.schema, v, true)) problems.push(`${where}: query "${String(p.name)}"=${v} ${e}`);
  }

  for (const p of found.parameters.filter((x) => x.in === "header")) {
    const value = req.headers.get(String(p.name));
    if (value === null) {
      if (p.required === true) problems.push(`${where}: required header ${String(p.name)} is not sent`);
      continue;
    }
    for (const e of validateAgainst(spec, p.schema, value)) problems.push(`${where}: header ${String(p.name)} ${e}`);
  }

  const requestBody = found.op.requestBody === undefined ? undefined : deref(spec, found.op.requestBody);
  if (requestBody === undefined) {
    if (req.body !== undefined) problems.push(`${where}: sends a body, but the operation takes none`);
  } else if (req.body === undefined) {
    if ((requestBody as Json).required === true) problems.push(`${where}: the request body is required and none is sent`);
  } else {
    const media = ((requestBody as Json).content as Json | undefined)?.["application/json"] as Json | undefined;
    if (media === undefined) problems.push(`${where}: the operation takes no application/json body`);
    else {
      if (req.headers.get("content-type") !== "application/json") problems.push(`${where}: a JSON body needs Content-Type: application/json`);
      let parsed: unknown;
      try {
        parsed = JSON.parse(req.body);
      } catch {
        problems.push(`${where}: the body is not JSON`);
      }
      if (parsed !== undefined) for (const e of validateAgainst(spec, media.schema, parsed)) problems.push(`${where}: body ${e}`);
    }
  }
  return problems;
}

/** The `enum` values the spec allows at `schema` (following $ref), or undefined when it has none. */
export function enumOf(spec: Spec, schema: unknown): unknown[] | undefined {
  if (schema === undefined) return undefined;
  const s = deref(spec, schema);
  return Array.isArray(s.enum) ? (s.enum as unknown[]) : undefined;
}

/** A component schema by name. */
export function componentSchema(spec: Spec, name: string): Json {
  return deref(spec, { $ref: `#/components/schemas/${name}` });
}

/** The JSON request schema of an operation (following $ref), or undefined when it takes no JSON body. */
export function requestSchema(spec: Spec, method: string, path: string): Json | undefined {
  const found = findOperation(spec, method, path);
  const body = found?.op.requestBody === undefined ? undefined : deref(spec, found.op.requestBody);
  const media = ((body as Json | undefined)?.content as Json | undefined)?.["application/json"] as Json | undefined;
  return media === undefined ? undefined : deref(spec, media.schema);
}

/** The schema of property `name` of an object schema (following $ref), or undefined. */
export function propertyOf(spec: Spec, schema: Json | undefined, name: string): Json | undefined {
  const prop = (schema?.properties as Json | undefined)?.[name];
  return prop === undefined ? undefined : deref(spec, prop);
}

/** The item schema of an array schema (following $ref), or undefined. */
export function itemsOf(spec: Spec, schema: Json | undefined): Json | undefined {
  return schema?.items === undefined ? undefined : deref(spec, schema.items);
}
