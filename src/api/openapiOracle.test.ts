import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  availableSpecs, deref, enumOf, findOperation, itemsOf, judgeRequest, loadSpec, propertyOf, requestSchema, specDir, specPath, validateSchema,
  type Json, type SentRequest, type Spec,
} from "../test/openapi";

// The oracle behind contract.test.ts must be able to say no. These cases use a small inline document, so they run
// everywhere (contract.test.ts itself needs the producers' real specs), and each rule of judgeRequest has a request
// that breaks it and one that does not.

const SPEC: Spec = {
  doc: parse(`
openapi: 3.0.3
paths:
  /moves/claims:
    post:
      parameters: [{ $ref: '#/components/parameters/Key' }]
      requestBody: { required: true, content: { application/json: { schema: { $ref: '#/components/schemas/Claim' } } } }
  /moves/{moveId}:
    parameters: [{ name: moveId, in: path, required: true, schema: { type: string } }]
    get: {}
    post:
      parameters: [{ $ref: '#/components/parameters/Key' }]
  /items:
    get:
      parameters:
        - { name: limit, in: query, schema: { type: integer, minimum: 1, maximum: 500 } }
        - { name: state, in: query, required: true, schema: { type: string, enum: [Open, Closed] } }
    put:
      parameters: [{ $ref: '#/components/parameters/Key' }]
      requestBody: { content: { application/json: { schema: { type: object } } } }
  /nobody:
    post:
      requestBody: { content: { text/plain: { schema: { type: string } } } }
components:
  parameters:
    Key: { name: Idempotency-Key, in: header, required: true, schema: { type: string, minLength: 1, maxLength: 8, pattern: '^[ -~]+$' } }
  schemas:
    Claim:
      type: object
      additionalProperties: false
      required: [siteId, kind]
      properties:
        siteId: { type: string }
        kind: { type: string, enum: [SPOT, DOOR] }
        note: { type: string, nullable: true }
        trailers: { type: array, items: { $ref: '#/components/schemas/Trailer' } }
    Trailer:
      type: object
      properties: { unit: { type: string } }
`),
};

const JSON_KEY = { "Idempotency-Key": "k-1", "Content-Type": "application/json" };
const req = (method: string, url: string, headers: Record<string, string> = {}, body?: unknown): SentRequest => ({
  method,
  url,
  headers: new Headers(headers),
  body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
});
const GOOD_CLAIM = { siteId: "WH1", kind: "SPOT" };
const claim = (body: unknown, headers: Record<string, string> = JSON_KEY) => judgeRequest(SPEC, req("POST", "/moves/claims", headers, body));

describe("judgeRequest: the route", () => {
  it("accepts a request the spec describes", () => {
    expect(claim(GOOD_CLAIM)).toEqual([]);
  });
  it.each([
    ["an unknown path", "POST", "/moves/claims/extra"],
    ["an unknown path with a missing segment", "POST", "/"],
    ["a method the path does not have", "DELETE", "/moves/claims"],
    ["PATCH on a path with only post/get", "PATCH", "/moves/m-1"],
  ])("refuses %s", (_name, method, url) => {
    expect(judgeRequest(SPEC, req(method, url, JSON_KEY, GOOD_CLAIM))).toEqual([`${method} ${url} is not an operation of the spec`]);
  });
  it("a literal segment wins over a {parameter}, in either order of the document", () => {
    expect(findOperation(SPEC, "POST", "/moves/claims")?.template).toBe("/moves/claims");
    expect(findOperation(SPEC, "POST", "/moves/m-9")?.template).toBe("/moves/{moveId}");
    expect(findOperation(SPEC, "GET", "/moves/claims")?.template).toBe("/moves/{moveId}");
  });
  it("a {parameter} needs a non-empty segment, and path-level parameters are inherited", () => {
    expect(findOperation(SPEC, "GET", "/moves/")).toBeUndefined();
    expect(findOperation(SPEC, "GET", "/moves/m-1")?.parameters.map((p) => p.name)).toEqual(["moveId"]);
    expect(findOperation(SPEC, "POST", "/moves/m-1")?.parameters.map((p) => p.name)).toEqual(["moveId", "Idempotency-Key"]);
  });
});

describe("judgeRequest: headers", () => {
  it("a required header must be sent", () => {
    expect(claim(GOOD_CLAIM, { "Content-Type": "application/json" })).toEqual(["POST /moves/claims: required header Idempotency-Key is not sent"]);
  });
  it.each([
    ["a key over 8 characters", "123456789"],
    ["a key outside printable ASCII", "k-\u00e9"],
  ])("a header value must fit its schema: %s", (_name, value) => {
    expect(claim(GOOD_CLAIM, { "Idempotency-Key": value, "Content-Type": "application/json" }).join()).toContain("header Idempotency-Key");
  });
  it("an empty key is refused too (minLength)", () => {
    const headers = new Headers({ "Content-Type": "application/json" });
    headers.set("Idempotency-Key", "");
    expect(judgeRequest(SPEC, { method: "POST", url: "/moves/claims", headers, body: JSON.stringify(GOOD_CLAIM) }).join()).toContain("header Idempotency-Key");
  });
});

describe("judgeRequest: the body", () => {
  it("a required body must be sent, a JSON body needs its Content-Type", () => {
    expect(claim(undefined)).toEqual(["POST /moves/claims: the request body is required and none is sent"]);
    expect(claim(GOOD_CLAIM, { "Idempotency-Key": "k-1" })).toEqual(["POST /moves/claims: a JSON body needs Content-Type: application/json"]);
  });
  it("an operation with no request body takes none", () => {
    expect(judgeRequest(SPEC, req("POST", "/moves/m-1", JSON_KEY, {}))).toEqual(["POST /moves/{moveId}: sends a body, but the operation takes none"]);
    expect(judgeRequest(SPEC, req("POST", "/moves/m-1", { "Idempotency-Key": "k" }))).toEqual([]);
  });
  it("an optional body may be left out", () => {
    expect(judgeRequest(SPEC, req("PUT", "/items", JSON_KEY))).toEqual([]);
  });
  it("an operation that takes no application/json body refuses one", () => {
    expect(judgeRequest(SPEC, req("POST", "/nobody", { "Content-Type": "application/json" }, {}))).toEqual(["POST /nobody: the operation takes no application/json body"]);
  });
  it("a body that is not JSON is named", () => {
    expect(claim("{nope")).toEqual(["POST /moves/claims: the body is not JSON"]);
  });
  it.each([
    ["an unknown field", { ...GOOD_CLAIM, extra: 1 }, "must NOT have additional properties"],
    ["a missing required field", { siteId: "WH1" }, "must have required property"],
    ["a value outside the enum", { siteId: "WH1", kind: "GARAGE" }, "must be equal to one of the allowed values"],
    ["a field of the wrong type", { siteId: 7, kind: "SPOT" }, "must be string"],
    ["a wrong item inside a $ref'd array", { ...GOOD_CLAIM, trailers: [{ unit: 4 }] }, "must be string"],
  ])("refuses %s", (_name, body, message) => {
    expect(claim(body).join()).toContain(message);
  });
  it("accepts null where the spec says nullable, and a well-formed array", () => {
    expect(claim({ ...GOOD_CLAIM, note: null, trailers: [{ unit: "TRL-1" }] })).toEqual([]);
  });
});

describe("judgeRequest: query parameters", () => {
  const get = (q: string) => judgeRequest(SPEC, req("GET", `/items${q}`));
  it("accepts declared parameters inside their bounds", () => {
    expect(get("?state=Open&limit=500")).toEqual([]);
    expect(get("?state=Closed&limit=1")).toEqual([]);
  });
  it("refuses an undeclared parameter, a missing required one, a repeated one", () => {
    expect(get("?state=Open&cursor=x")).toEqual(['GET /items: query parameter "cursor" is not declared (the service answers 400 unknown-query-parameter)']);
    expect(get("")).toEqual(['GET /items: required query parameter "state" is missing']);
    expect(get("?state=Open&state=Closed")).toEqual(['GET /items: query parameter "state" is repeated']);
  });
  it.each([["limit=0"], ["limit=501"], ["limit=ten"], ["limit=1.5"]])("refuses %s", (limit) => {
    expect(get(`?state=Open&${limit}`).join()).toContain('query "limit"');
  });
  it("refuses a value outside the enum", () => {
    expect(get("?state=Pending").join()).toContain('query "state"=Pending');
  });
});

describe("schema helpers", () => {
  it("deref follows chains and JSON-pointer escapes, and returns plain objects untouched", () => {
    const spec: Spec = { doc: { components: { a: { $ref: "#/components/b" }, b: { v: 1 }, "x/y": { w: 2 } } } };
    expect(deref(spec, { $ref: "#/components/a" })).toEqual({ v: 1 });
    expect(deref(spec, { $ref: "#/components/x~1y" })).toEqual({ w: 2 });
    expect(deref(spec, { plain: true })).toEqual({ plain: true });
  });
  it("requestSchema, propertyOf, itemsOf and enumOf read through $ref", () => {
    const body = requestSchema(SPEC, "POST", "/moves/claims");
    expect(enumOf(SPEC, propertyOf(SPEC, body, "kind"))).toEqual(["SPOT", "DOOR"]);
    expect(itemsOf(SPEC, propertyOf(SPEC, body, "trailers"))?.type).toBe("object");
    expect(requestSchema(SPEC, "GET", "/items")).toBeUndefined();
    expect(requestSchema(SPEC, "POST", "/nobody")).toBeUndefined();
    expect(propertyOf(SPEC, body, "missing")).toBeUndefined();
    expect(itemsOf(SPEC, body)).toBeUndefined();
    expect(enumOf(SPEC, undefined)).toBeUndefined();
    expect(enumOf(SPEC, propertyOf(SPEC, body, "siteId"))).toBeUndefined();
  });
  it("validateSchema reports what is wrong, with where", () => {
    expect(validateSchema(SPEC, requestSchema(SPEC, "POST", "/moves/claims"), GOOD_CLAIM)).toEqual([]);
    expect(validateSchema(SPEC, requestSchema(SPEC, "POST", "/moves/claims"), { siteId: 1, kind: "SPOT" })[0]).toMatch(/^\/siteId must be string/);
  });
});

describe("where the specs are read from", () => {
  it("FLOOR_SPEC_DIR wins, else the parent directory; the file is <dir>/<service>/apis/openapi.yaml", () => {
    expect(specDir({ FLOOR_SPEC_DIR: "/tmp/specs" })).toBe("/tmp/specs");
    expect(specDir({})).toBe(join(process.cwd(), ".."));
    expect(specPath("yard-management", "/tmp/specs")).toBe("/tmp/specs/yard-management/apis/openapi.yaml");
  });
  it("availableSpecs lists exactly the services whose file exists; loadSpec parses it once", () => {
    const dir = mkdtempSync(join(tmpdir(), "floor-specs-"));
    try {
      expect(availableSpecs(dir)).toEqual([]);
      mkdirSync(join(dir, "inbound-receiving", "apis"), { recursive: true });
      writeFileSync(specPath("inbound-receiving", dir), "openapi: 3.0.3\npaths: {}\n");
      expect(availableSpecs(dir)).toEqual(["inbound-receiving"]);
      const spec = loadSpec("inbound-receiving", dir);
      expect((spec.doc as Json).openapi).toBe("3.0.3");
      expect(loadSpec("inbound-receiving", dir)).toBe(spec);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
