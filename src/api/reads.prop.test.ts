import { describe, expect } from "vitest";
import { fc, test } from "@fast-check/vitest";
import { getJson, listOpenReceipts, OPEN_RECEIPTS_MAX_PAGES, RECEIVING_BASE, type Receipt } from "./inboundReceiving";
import { YARD_LIST_MAX_PAGES, yardReads, type Visit } from "./yardManagement";
import { fcParams } from "../test/fastCheck";

/** Cursors are opaque to the client: everything a real one could hold, including URL-hostile characters. */
const cursorChars = fc.constantFrom(..."abcXYZ019-_=+/&? %#:é".split(""));
const cursor = fc.array(cursorChars, { minLength: 1, maxLength: 12 }).map((a) => a.join(""));

interface FakeServer {
  fetch: typeof fetch;
  requests: URL[];
}

/** A keyset-paged list endpoint over `items`; page n is reached by the cursor the previous page returned. */
function pagedServer<T>(items: readonly T[], pageSize: number, tokens: readonly string[], onItems: (page: T[], next: string | undefined) => unknown = (page, next) => ({ items: page, ...(next === undefined ? {} : { nextCursor: next }) })): FakeServer {
  const requests: URL[] = [];
  const server = async (input: string | URL | Request): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, "http://floor.test");
    requests.push(url);
    const asked = url.searchParams.get("cursor");
    const pageNo = asked === null ? 0 : tokens.indexOf(asked) + 1;
    if (pageNo === 0 && asked !== null) return new Response(JSON.stringify({ type: "about:blank", title: "bad cursor", status: 400 }), { status: 400 });
    const page = items.slice(pageNo * pageSize, (pageNo + 1) * pageSize);
    const more = (pageNo + 1) * pageSize < items.length;
    return new Response(JSON.stringify(onItems([...page], more ? tokens[pageNo] : undefined)), { status: 200 });
  };
  return { fetch: server as unknown as typeof fetch, requests };
}

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ receiptId: `r-${i}` }) as unknown as Receipt);
const uniqueTokens = (n: number) => fc.uniqueArray(cursor, { minLength: n, maxLength: n });

describe("pagination (properties)", () => {
  // Within the page bound: past it the walk stops on purpose (next test).
  const fitsIn = (maxPages: number) => (n: number, pageSize: number) => Math.ceil(n / pageSize) <= maxPages;
  const sized = (maxN: number, maxSize: number, maxPages: number) =>
    fc.tuple(fc.integer({ min: 0, max: maxN }), fc.integer({ min: 1, max: maxSize })).filter(([n, size]) => fitsIn(maxPages)(n, size));

  test.prop([sized(90, 50, OPEN_RECEIPTS_MAX_PAGES), fc.array(cursor, { minLength: 90, maxLength: 90 }).map((a) => a.map((c, i) => `${i}:${c}`))], fcParams())(
    "open receipts: the pages concatenate to the full list, in order, with no gaps and no duplicates, whatever the cursors look like",
    async ([n, pageSize], tokens) => {
      const all = rows(n);
      const server = pagedServer(all, pageSize, tokens);
      const result = await listOpenReceipts(server.fetch);
      expect(result).toEqual({ state: "done", data: { items: all } });
      expect(server.requests).toHaveLength(Math.max(1, Math.ceil(n / pageSize)));
      for (const r of server.requests) expect(r.searchParams.get("state")).toBe("Open");
    },
  );

  test.prop([sized(60, 30, YARD_LIST_MAX_PAGES), uniqueTokens(60)], fcParams())(
    "yard lists: same guarantee, cursor and filters travel as query parameters",
    async ([n, pageSize], tokens) => {
      const all = Array.from({ length: n }, (_, i) => ({ visitId: `v-${i}` }) as unknown as Visit);
      const server = pagedServer(all, pageSize, tokens);
      const result = await yardReads.listVisits({ siteId: "WH1 & co", tractorPlate: "A/B?" }, server.fetch);
      expect(result).toEqual({ state: "done", data: all });
      for (const r of server.requests) {
        expect(r.searchParams.get("siteId")).toBe("WH1 & co");
        expect(r.searchParams.get("tractorPlate")).toBe("A/B?");
        expect(r.searchParams.get("limit")).toBe("500");
      }
    },
  );

  test.prop([cursor], fcParams())("a server that never stops paging cannot loop the screen: open receipts stop at the page bound and say there is more", async (c) => {
    let calls = 0;
    const endless = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ items: [], nextCursor: c }), { status: 200 });
    }) as unknown as typeof fetch;
    const result = await listOpenReceipts(endless);
    expect(calls).toBe(OPEN_RECEIPTS_MAX_PAGES);
    expect(result).toEqual({ state: "done", data: { items: [], nextCursor: c } });
  });

  test.prop([cursor], fcParams())("yard lists stop at their page bound too", async (c) => {
    let calls = 0;
    const endless = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ items: [], nextCursor: c }), { status: 200 });
    }) as unknown as typeof fetch;
    await yardReads.listMoves({ siteId: "s" }, endless);
    expect(calls).toBe(YARD_LIST_MAX_PAGES);
  });

  test.prop([fc.integer({ min: 2, max: 30 }), fc.integer({ min: 0, max: 29 }), fc.constantFrom(404, 409, 500, 503)], fcParams())(
    "a page that fails stops the walk and the failure is returned, not a partial list",
    async (pageSize, failAt, status) => {
      const all = rows(30);
      const tokens = Array.from({ length: 30 }, (_, i) => `t${i}`);
      const inner = pagedServer(all, pageSize, tokens).fetch;
      let n = 0;
      const flaky = (async (input: string) => (n++ === failAt % Math.ceil(30 / pageSize) ? new Response("down", { status }) : (inner as (i: string) => Promise<Response>)(input))) as unknown as typeof fetch;
      const result = await listOpenReceipts(flaky);
      expect(result.state).toBe("problem");
    },
  );
});

describe("reads never throw (fuzz)", () => {
  const status = fc.constantFrom(200, 201, 204, 304, 400, 404, 409, 500, 502, 503);
  const body = fc.oneof(fc.string({ unit: "binary", maxLength: 80 }), fc.jsonValue().map((j) => JSON.stringify(j)));

  test.prop([status, body], fcParams())("getJson: every answer is done, problem or unreachable", async (code, text) => {
    const fetchFn = (async () => new Response(code === 204 || code === 304 ? null : text, { status: code })) as unknown as typeof fetch;
    const result = await getJson<unknown>(`${RECEIVING_BASE}/receipts/x`, fetchFn);
    expect(["done", "problem", "unreachable"]).toContain(result.state);
    if (code >= 400) expect(result.state).toBe("problem");
  });

  test.prop([fc.anything()], fcParams())("getJson: a network failure of any kind is `unreachable`", async (thrown) => {
    const fetchFn = (async () => {
      throw thrown;
    }) as unknown as typeof fetch;
    expect(await getJson("/api/x", fetchFn)).toEqual({ state: "unreachable" });
  });

  test.prop([fc.jsonValue()], fcParams())("a 200 whose JSON is not a page is a handled problem, never an exception (open receipts and yard lists)", async (json) => {
    const fetchFn = (async () => new Response(JSON.stringify(json), { status: 200 })) as unknown as typeof fetch;
    const pageLike = typeof json === "object" && json !== null && !Array.isArray(json) && Array.isArray(json.items);
    for (const result of [await listOpenReceipts(fetchFn), await yardReads.listVisits({ siteId: "s" }, fetchFn)]) {
      expect(["done", "problem"]).toContain(result.state);
      if (!pageLike) expect(result.state).toBe("problem");
    }
  });
});
