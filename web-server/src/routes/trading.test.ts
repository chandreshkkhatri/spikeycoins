import { describe, expect, it, vi } from "vitest";
import type { RequestHandler, Response } from "express";
import type { AuthenticatedRequest } from "../lib/auth-middleware";
import router from "./trading";

const mocks = vi.hoisted(() => ({
  account: vi.fn(),
  exchange: vi.fn(),
  algo: vi.fn(async () => [] as unknown[]),
}));
vi.mock("../lib/broker-factory", () => ({
  BrokerFactory: { getBinanceClient: () => ({
    getFuturesAccount: mocks.account,
    getFuturesPositions: async () => [],
    getFuturesOpenOrders: async () => [],
    getFuturesOpenAlgoOrders: mocks.algo,
    getFuturesExchangeInfo: mocks.exchange,
    getFuturesLeverageBrackets: async () => [{ symbol: "BTCUSDT", brackets: [{ initialLeverage: 20 }] }],
  }) },
}));

interface Summary {
  success: boolean;
  orders?: Array<{ id?: string; type?: string; closePosition?: boolean; reduceOnly?: boolean }>;
  asOf: number;
  accountDetails: { availableBalance: number };
  symbolInfo: { verified: boolean; maxLeverage?: number } | null;
}
let sequence = 0;
const lastHeaders: Record<string, string> = {};
function invoke(accountId: string, extraQuery: Record<string, string> = {}): Promise<Summary> {
  const layer = (router.stack as Array<{ route?: { path: string; stack: Array<{ handle: RequestHandler }> } }>)
    .find(item => item.route?.path === "/summary")!.route!;
  const handler = layer.stack.at(-1)!.handle;
  return new Promise((resolve, reject) => {
    const response = {
      set(values: Record<string, string>) { Object.assign(lastHeaders, values); return response; },
      json(value: Summary) { resolve(value); return response; },
    };
    handler({
      query: { symbol: "BTCUSDT", ...extraQuery },
      account: { _id: accountId, accountType: "binance", metadata: { tradingSegment: "usdm" } },
    } as unknown as AuthenticatedRequest, response as unknown as Response, reject);
  });
}
describe("trading summary readiness", () => {
  it("awaits cache hits and preserves zero balance and original source time", async () => {
    mocks.account.mockResolvedValue({
      totalMaintMargin: "10", totalMarginBalance: "1000", availableBalance: "0", totalUnrealizedProfit: "0",
    });
    mocks.exchange.mockResolvedValue({ symbols: [{
      symbol: "BTCUSDT", filters: [
        { filterType: "PRICE_FILTER", tickSize: "0.01" },
        { filterType: "LOT_SIZE", stepSize: "0.001", minQty: "0.001" },
        { filterType: "MIN_NOTIONAL", notional: "5" },
      ],
    }] });
    const accountId = "summary-" + ++sequence;
    const first = await invoke(accountId);
    const cached = await invoke(accountId);
    expect(cached.success).toBe(true);
    expect(cached.asOf).toBe(first.asOf);
    expect(cached.accountDetails.availableBalance).toBe(0);
    expect(cached.symbolInfo?.verified).toBe(true);
    expect(cached.symbolInfo?.maxLeverage).toBe(20);
  });

  it("does not verify rules filled with fallback defaults", async () => {
    mocks.exchange.mockResolvedValue({ symbols: [{ symbol: "BTCUSDT", filters: [] }] });
    const result = await invoke("summary-" + ++sequence);
    expect(result.symbolInfo?.verified).toBe(false);
  });

  // TA-025: a refresh right after a mutation must not be answered from the 10s cache.
  it("bypasses the cache when fresh=1 and never lets the browser store the response", async () => {
    mocks.account.mockClear();
    mocks.account.mockResolvedValue({
      totalMaintMargin: "10", totalMarginBalance: "1000", availableBalance: "5", totalUnrealizedProfit: "0",
    });
    const accountId = "summary-" + ++sequence;
    await invoke(accountId);
    for (const key of Object.keys(lastHeaders)) delete lastHeaders[key];
    await invoke(accountId, { fresh: "1" });

    expect(mocks.account).toHaveBeenCalledTimes(2);
    expect(lastHeaders["X-Cache"]).toBeUndefined();
    expect(lastHeaders["Cache-Control"]).toBe("private, no-store");
  });

  // TA-036: whole-position stops must stay recognisable so the UI counts them as coverage
  it("keeps closePosition/reduceOnly on normalised algo orders", async () => {
    mocks.account.mockResolvedValue({
      totalMaintMargin: "0", totalMarginBalance: "100", availableBalance: "100", totalUnrealizedProfit: "0",
    });
    mocks.algo.mockResolvedValueOnce([
      { algoId: 11, symbol: "BTCUSDT", side: "SELL", orderType: "STOP_MARKET", quantity: "0", triggerPrice: "90", closePosition: true, reduceOnly: false },
      { algoId: 12, symbol: "BTCUSDT", side: "SELL", orderType: "TAKE_PROFIT_MARKET", quantity: "0.5", triggerPrice: "120", closePosition: false, reduceOnly: true },
    ]);
    const result = await invoke("summary-" + ++sequence);
    const byId = Object.fromEntries((result.orders || []).map((o) => [o.id, o]));
    expect(byId["11"]).toMatchObject({ type: "STOP_MARKET", closePosition: true, reduceOnly: false });
    expect(byId["12"]).toMatchObject({ type: "TAKE_PROFIT_MARKET", closePosition: false, reduceOnly: true });
  });
});
