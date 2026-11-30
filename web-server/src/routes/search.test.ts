import { afterEach, describe, expect, it, vi } from "vitest";
import axios from "axios";
import { Request, RequestHandler, Response } from "express";
import router, { searchRateLimiter } from "./search";
import { requireAuth } from "../lib/auth-middleware";
import { BinanceService } from "../lib/binance-service";

interface Layer {
  handle: RequestHandler;
  route?: { path: string; stack: Array<{ handle: RequestHandler }> };
}
interface SearchBody {
  success?: boolean;
  error?: string;
  results?: Array<{ symbol: string; segment: string }>;
}

function invokeSearch(query: Record<string, string>): Promise<{ status: number; body: SearchBody }> {
  const route = (router.stack as Layer[]).find((l) => l.route?.path === "/symbols")?.route;
  if (!route) throw new Error("Missing /symbols route");
  const handler = route.stack[route.stack.length - 1].handle;
  return new Promise((resolve, reject) => {
    let status = 200;
    const res = {
      status(code: number) { status = code; return res; },
      json(body: SearchBody) { resolve({ status, body }); return res; },
    };
    handler({ query } as unknown as Request, res as unknown as Response, reject);
  });
}

const futuresInfo = {
  symbols: [
    { symbol: "BTCUSDT", baseAsset: "BTC", quoteAsset: "USDT", status: "TRADING", contractType: "PERPETUAL" },
    { symbol: "BTCDOMUSDT", baseAsset: "BTCDOM", quoteAsset: "USDT", status: "TRADING", contractType: "PERPETUAL" },
    { symbol: "BTCSTUSDT", baseAsset: "BTCST", quoteAsset: "USDT", status: "SETTLING", contractType: "PERPETUAL" },
  ],
};

describe("GET /api/search/symbols", () => {
  afterEach(() => vi.restoreAllMocks());

  // TA-070 / BG-044
  it("requires authentication and per-user rate limiting for every search route", () => {
    const layers = router.stack as Layer[];
    const firstRouteIndex = layers.findIndex((l) => l.route);
    const authIndex = layers.findIndex((l) => !l.route && l.handle === requireAuth);
    const limiterIndex = layers.findIndex((l) => !l.route && l.handle === searchRateLimiter);
    expect(authIndex).toBeGreaterThanOrEqual(0);
    expect(limiterIndex).toBeGreaterThan(authIndex);
    expect(limiterIndex).toBeLessThan(firstRouteIndex);
  });

  it("searches cached USD-M futures contracts (not spot) and skips non-trading ones", async () => {
    const futuresSpy = vi
      .spyOn(BinanceService.prototype, "getFuturesExchangeInfo")
      .mockResolvedValue(futuresInfo);
    const axiosSpy = vi.spyOn(axios, "get");

    const { status, body } = await invokeSearch({ query: "btc", vendor: "binance" });

    expect(status).toBe(200);
    expect(futuresSpy).toHaveBeenCalledTimes(1);
    expect(axiosSpy).not.toHaveBeenCalled(); // no direct, uncached upstream call
    expect(body.results?.map((r) => r.symbol)).toEqual(["BTCUSDT", "BTCDOMUSDT"]);
    expect(body.results?.every((r) => r.segment === "USD-M")).toBe(true);
  });

  it("reports an upstream failure instead of returning an empty success", async () => {
    vi.spyOn(BinanceService.prototype, "getFuturesExchangeInfo").mockRejectedValue(new Error("down"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { status, body } = await invokeSearch({ query: "btc", vendor: "binance" });

    expect(status).toBe(502);
    expect(body.error).toMatch(/Binance symbols/);
  });
});
