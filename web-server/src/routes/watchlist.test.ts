import { afterEach, describe, expect, it, vi } from "vitest";
import type { RequestHandler, Response } from "express";
import router from "./watchlist";
import Watchlist from "../models/watchlist";
import { DEMO_ACCOUNT_ID } from "../lib/demo-account-service";

interface RouteLayer {
  route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: RequestHandler }> };
}
interface Result {
  status: number;
  body: { error?: string; success?: boolean; watchlist?: { symbols?: unknown[]; name?: string } };
}

function invoke(
  method: "get" | "post" | "delete",
  path: string,
  req: { query?: object; body?: object; params?: object },
): Promise<Result> {
  const route = (router.stack as RouteLayer[]).find(
    (l) => l.route?.path === path && l.route.methods[method],
  )?.route;
  if (!route) throw new Error(`Missing ${method} ${path}`);
  const handler = route.stack.at(-1)!.handle;
  return new Promise((resolve, reject) => {
    let status = 200;
    const res = {
      status(code: number) { status = code; return res; },
      json(body: Result["body"]) { resolve({ status, body }); return res; },
    };
    handler(
      { user: { id: "user-1" }, query: {}, body: {}, params: {}, ...req } as never,
      res as unknown as Response,
      reject,
    );
  });
}

describe("watchlist route input validation (TA-074)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("rejects a non-ObjectId watchlistId with 400 instead of a CastError 500", async () => {
    const findById = vi.spyOn(Watchlist, "findById");
    const result = await invoke("get", "/symbols", { query: { watchlistId: "system-binance-futures" } });
    expect(result.status).toBe(400);
    expect(result.body.error).toBe("Invalid watchlistId");
    expect(findById).not.toHaveBeenCalled();
  });

  it("rejects query-operator objects in place of ids", async () => {
    const result = await invoke("get", "/", { query: { accountId: { $ne: "" } } });
    expect(result.status).toBe(400);
    expect(result.body.error).toBe("Invalid accountId");
  });

  it("validates the name and sanitises symbols when creating a watchlist", async () => {
    const save = vi.spyOn(Watchlist.prototype, "save").mockResolvedValue(undefined as never);

    const tooLong = await invoke("post", "/", {
      body: { accountId: DEMO_ACCOUNT_ID, marketType: "binance-futures", name: "x".repeat(51) },
    });
    expect(tooLong.status).toBe(400);

    const created = await invoke("post", "/", {
      body: {
        accountId: DEMO_ACCOUNT_ID,
        marketType: "binance-futures",
        name: "  Swing  ",
        symbols: ["BTCUSDT", { symbol: "ETHUSDT", exchange: "BINANCE", $where: "sleep(1000)", nested: { a: 1 } }],
      },
    });
    expect(created.status).toBe(201);
    expect(save).toHaveBeenCalled();
    expect(created.body.watchlist?.name).toBe("Swing");
    // Ignore Mongoose-managed fields (_id, addedAt default)
    const stored = (JSON.parse(JSON.stringify(created.body.watchlist?.symbols)) as Array<Record<string, unknown>>)
      .map((item) => Object.fromEntries(Object.entries(item).filter(([k]) => k !== "_id" && k !== "addedAt")));
    expect(stored).toEqual([{ symbol: "BTCUSDT" }, { symbol: "ETHUSDT", exchange: "BINANCE" }]);

    const bad = await invoke("post", "/", {
      body: { accountId: DEMO_ACCOUNT_ID, marketType: "binance-futures", name: "X", symbols: [{ symbol: "<script>" }] },
    });
    expect(bad.status).toBe(400);
  });

  it("stores only known fields when adding a symbol", async () => {
    const doc = { userId: "user-1", symbols: [] as unknown[], save: vi.fn().mockResolvedValue(undefined) };
    vi.spyOn(Watchlist, "findById").mockResolvedValue(doc as never);

    const result = await invoke("post", "/symbols", {
      body: { watchlistId: "a".repeat(24), item: { symbol: "Nifty 50", segment: "NSE_INDEX", isAdmin: true } },
    });
    expect(result.status).toBe(200);
    expect(doc.symbols).toEqual([{ symbol: "Nifty 50", segment: "NSE_INDEX" }]);

    const invalid = await invoke("post", "/symbols", { body: { watchlistId: "a".repeat(24), symbol: "x".repeat(65) } });
    expect(invalid.status).toBe(400);
  });

  it("rejects a malformed id on delete", async () => {
    const result = await invoke("delete", "/:id", { params: { id: "not-an-id" } });
    expect(result.status).toBe(400);
  });
});
