import { describe, expect, it } from "vitest";
import { listOpenReceipts } from "./inboundReceiving";
import { yardReads } from "./yardManagement";

const answering = (body: string): typeof fetch => (async () => new Response(body, { status: 200 })) as unknown as typeof fetch;

describe("a 200 whose body is not a page is a handled problem (shrunk by fast-check)", () => {
  it.each(['""', "null", "{}", "[]", "42", '{"items":"x"}', '{"message":"ok"}'])("open receipts and yard lists answer a 502-shaped problem for %s", async (body) => {
    const receipts = await listOpenReceipts(answering(body));
    expect(receipts).toMatchObject({ state: "problem", problem: { status: 502 } });
    const visits = await yardReads.listVisits({ siteId: "s" }, answering(body));
    expect(visits).toMatchObject({ state: "problem", problem: { status: 502 } });
  });

  it("a page with no items is still a page", async () => {
    expect(await listOpenReceipts(answering('{"items":[]}'))).toEqual({ state: "done", data: { items: [] } });
  });
});
