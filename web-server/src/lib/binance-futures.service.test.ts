import { afterEach, describe, expect, it, vi } from "vitest";
import { BinanceFuturesService } from "./binance-futures.service";
import type { BinanceClientBase } from "./binance-client-base";

function createMockClient() {
  const post = vi.fn().mockResolvedValue({ data: { algoId: 123 } });
  const del = vi.fn().mockResolvedValue({ data: { code: 200, msg: "success" } });
  const client = {
    futuresClient: { post, delete: del },
    signRequest: vi.fn((params: Record<string, unknown>) =>
      new URLSearchParams(
        Object.entries(params).map(([k, v]) => [k, String(v)]),
      ).toString(),
    ),
  } as unknown as BinanceClientBase;
  return { client, post, del };
}

describe("BinanceFuturesService (Algo orders & cancelAll)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("places TRAILING_STOP_MARKET algo orders with callbackRate and activationPrice", async () => {
    const { client, post } = createMockClient();
    const service = new BinanceFuturesService(client);

    const res = await service.placeFuturesAlgoOrder({
      symbol: "BTCUSDT",
      side: "SELL",
      type: "TRAILING_STOP_MARKET",
      quantity: 0.1,
      callbackRate: 1.5,
      activationPrice: 70000,
      reduceOnly: true,
    });

    expect(res).toEqual({ algoId: 123 });
    expect(post).toHaveBeenCalledTimes(1);
    const url = post.mock.calls[0][0] as string;
    expect(url).toContain("/fapi/v1/algoOrder?");
    expect(url).toContain("type=TRAILING_STOP_MARKET");
    expect(url).toContain("callbackRate=1.5");
    expect(url).toContain("activationPrice=70000");
    expect(url).not.toContain("triggerPrice=");
  });

  it("rejects TRAILING_STOP_MARKET without callbackRate and STOP_MARKET without triggerPrice", async () => {
    const { client } = createMockClient();
    const service = new BinanceFuturesService(client);

    await expect(
      service.placeFuturesAlgoOrder({
        symbol: "BTCUSDT",
        side: "SELL",
        type: "TRAILING_STOP_MARKET",
        quantity: 0.1,
      }),
    ).rejects.toThrow(/callbackRate is required/);

    await expect(
      service.placeFuturesAlgoOrder({
        symbol: "BTCUSDT",
        side: "SELL",
        type: "STOP_MARKET",
        quantity: 0.1,
      }),
    ).rejects.toThrow(/triggerPrice is required/);
  });

  it("cancelAllFuturesOrders cancels both regular and algo open orders", async () => {
    const { client, del } = createMockClient();
    const service = new BinanceFuturesService(client);

    const res = await service.cancelAllFuturesOrders("ETHUSDT");

    expect(del).toHaveBeenCalledTimes(2);
    const urls = del.mock.calls.map((c) => c[0] as string);
    expect(urls.some((u) => u.startsWith("/fapi/v1/allOpenOrders?"))).toBe(true);
    expect(urls.some((u) => u.startsWith("/fapi/v1/algoOpenOrders?"))).toBe(true);
    expect(res.regular).toEqual({ code: 200, msg: "success" });
    expect(res.algo).toEqual({ code: 200, msg: "success" });
  });
});
