import { afterEach, describe, expect, it, vi } from "vitest";
import binanceOrderMonitor from "./binance-order-monitor";

describe("BinanceOrderMonitor ALGO_UPDATE handling", () => {
  afterEach(() => vi.restoreAllMocks());

  it("triggers cleanupOrdersForSymbol when a non-protective algo entry order is CANCELED", async () => {
    const monitor = binanceOrderMonitor as unknown as {
      handleMessage: (conn: unknown, rawData: string) => void;
      cleanupOrdersForSymbol: (conn: unknown, symbol: string) => Promise<void>;
    };

    const cleanupSpy = vi
      .spyOn(monitor, "cleanupOrdersForSymbol")
      .mockResolvedValue(undefined);
    const conn = { accountId: "acc-1", userId: "user-1" };

    monitor.handleMessage(
      conn,
      JSON.stringify({
        e: "ALGO_UPDATE",
        E: 1750515742303,
        T: 1750515742297,
        o: {
          s: "BTCUSDT",
          algoId: 999,
          S: "BUY",
          o: "STOP_MARKET",
          X: "CANCELED",
          R: false,
          cp: false,
        },
      }),
    );

    expect(cleanupSpy).toHaveBeenCalledWith(conn, "BTCUSDT");
  });

  it("does not trigger cleanupOrdersForSymbol when a protective (reduceOnly/closePosition) algo order is CANCELED", () => {
    const monitor = binanceOrderMonitor as unknown as {
      handleMessage: (conn: unknown, rawData: string) => void;
      cleanupOrdersForSymbol: (conn: unknown, symbol: string) => Promise<void>;
    };

    const cleanupSpy = vi
      .spyOn(monitor, "cleanupOrdersForSymbol")
      .mockResolvedValue(undefined);
    const conn = { accountId: "acc-1", userId: "user-1" };

    monitor.handleMessage(
      conn,
      JSON.stringify({
        e: "ALGO_UPDATE",
        E: 1750515742303,
        T: 1750515742297,
        o: {
          s: "BTCUSDT",
          algoId: 1000,
          S: "SELL",
          o: "STOP_MARKET",
          X: "CANCELED",
          R: true,
          cp: false,
        },
      }),
    );

    expect(cleanupSpy).not.toHaveBeenCalled();
  });

  it("logs a warning when an algo order is REJECTED", () => {
    const monitor = binanceOrderMonitor as unknown as {
      handleMessage: (conn: unknown, rawData: string) => void;
    };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const conn = { accountId: "acc-1", userId: "user-1" };

    monitor.handleMessage(
      conn,
      JSON.stringify({
        e: "ALGO_UPDATE",
        E: 1750515742303,
        T: 1750515742297,
        o: {
          s: "ETHUSDT",
          algoId: 1001,
          S: "SELL",
          o: "TRAILING_STOP_MARKET",
          X: "REJECTED",
          rm: "Margin is insufficient",
        },
      }),
    );

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("Algo order REJECTED for ETHUSDT"),
    );
  });
});
