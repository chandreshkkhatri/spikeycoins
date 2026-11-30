import React, { ComponentProps, useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import type { AxiosResponse } from "axios";
import api from "@/lib/api";
import { AuthContext } from "./auth-context";
import { AccountContext, TradingAccount } from "./account-context";
import { TradingDataProvider, useTradingData } from "./trading-data-context";

type AuthValue = NonNullable<ComponentProps<typeof AuthContext.Provider>["value"]>;
type AccountValue = NonNullable<ComponentProps<typeof AccountContext.Provider>["value"]>;
type TradingData = ReturnType<typeof useTradingData>;

const authValue = {
  user: null,
  isLoggedIn: true,
  isLoading: false,
  error: null,
  login: async () => {},
  register: async () => {},
  loginWithGoogle: () => {},
  logout: async () => {},
  getAccessToken: () => "mock-token",
  refreshTokens: async () => true,
} as unknown as AuthValue;

function binanceAccount(id: string): TradingAccount {
  return { _id: id, accountName: id, accountType: "binance", isActive: true } as TradingAccount;
}

function summaryResponse(symbol: string, quantity = 1) {
  return {
    data: {
      success: true,
      positions: [{ id: `${symbol}-pos`, symbol, quantity, averagePrice: 100, pnl: 1, leverage: 5 }],
      orders: [],
      accountDetails: { equity: 1000, availableBalance: 900 },
      symbolInfo: { tickSize: "0.1", stepSize: "0.01", minQty: 0.01, minNotional: 5, maxLeverage: 50 },
    },
  } as AxiosResponse;
}

interface Deferred {
  resolve: (value: AxiosResponse) => void;
  config: { params?: Record<string, unknown> };
}

/** Routes api.get calls; each /trading/summary call is held until the test resolves it. */
function mockApi() {
  const summaryCalls: Deferred[] = [];
  const getSpy = vi.spyOn(api, "get").mockImplementation(((url: string, config: Deferred["config"] = {}) => {
    if (url === "/trading/summary") {
      return new Promise<AxiosResponse>((resolve) => summaryCalls.push({ resolve, config }));
    }
    // symbol-info prefetch etc.
    return Promise.resolve({ data: { success: false } } as AxiosResponse);
  }) as typeof api.get);
  const callsFor = (accountId: string) =>
    summaryCalls.filter((c) => c.config.params?.accountId === accountId);
  return { getSpy, summaryCalls, callsFor };
}

const probe: { current: TradingData | null } = { current: null };
const latest = (): TradingData => probe.current!;
function Consumer({ symbol }: { symbol: string }) {
  const ctx = useTradingData();
  const { setActiveSymbol } = ctx;
  useEffect(() => {
    probe.current = ctx;
  });
  useEffect(() => setActiveSymbol(symbol), [symbol, setActiveSymbol]);
  return null;
}

function Harness({ account, symbol = "BTCUSDT" }: { account: TradingAccount; symbol?: string }) {
  const accountValue = {
    selectedAccount: account,
    setSelectedAccount: () => {},
    accounts: [account],
    loadingAccounts: false,
    fetchAccounts: async () => {},
    error: null,
  } as AccountValue;
  return (
    <AuthContext.Provider value={authValue}>
      <AccountContext.Provider value={accountValue}>
        <TradingDataProvider>
          <Consumer symbol={symbol} />
        </TradingDataProvider>
      </AccountContext.Provider>
    </AuthContext.Provider>
  );
}

describe("TradingDataProvider refresh path", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.restoreAllMocks());

  // TA-003: a slow response for the previous account must never land under the new one.
  it("discards a late response for the previous account after switching", async () => {
    const { callsFor } = mockApi();
    const a = binanceAccount("race-A");
    const b = binanceAccount("race-B");

    const { rerender } = render(<Harness account={a} />);
    await waitFor(() => expect(callsFor("race-A")).toHaveLength(1));

    // Switch while A's request is still in flight: B's refresh must not be dropped.
    rerender(<Harness account={b} />);
    await waitFor(() => expect(callsFor("race-B")).toHaveLength(1));

    await act(async () => callsFor("race-B")[0].resolve(summaryResponse("ETHUSDT")));
    await act(async () => callsFor("race-A")[0].resolve(summaryResponse("BTCUSDT")));

    expect(latest().positions.map((p) => p.symbol)).toEqual(["ETHUSDT"]);
    expect(latest().error).toBeNull();
  });

  it("clears the previous account's data immediately on switch", async () => {
    const { callsFor } = mockApi();
    const a = binanceAccount("clear-A");
    const b = binanceAccount("clear-B");

    const { rerender } = render(<Harness account={a} />);
    await waitFor(() => expect(callsFor("clear-A")).toHaveLength(1));
    await act(async () => callsFor("clear-A")[0].resolve(summaryResponse("BTCUSDT")));
    expect(latest().positions).toHaveLength(1);

    rerender(<Harness account={b} />);
    // B has no local cache and its fetch is pending: nothing of A's may be shown.
    await waitFor(() => expect(callsFor("clear-B")).toHaveLength(1));
    expect(latest().positions).toEqual([]);
    expect(latest().accountDetails).toBeNull();
    expect(latest().lastRefresh).toBeNull();

    // ...and A's data must not have been persisted under B's localStorage key.
    expect(localStorage.getItem("spikeyCoins_tradingData_clear-B")).toBeNull();
  });

  // TA-025: refreshes after a mutation must bypass the client caches, throttle and server cache.
  it("forced refresh bypasses the throttle and caches and asks the server for fresh data", async () => {
    const { callsFor } = mockApi();
    const a = binanceAccount("force-A");

    render(<Harness account={a} />);
    await waitFor(() => expect(callsFor("force-A")).toHaveLength(1));
    await act(async () => callsFor("force-A")[0].resolve(summaryResponse("BTCUSDT", 1)));

    // A normal refresh inside the throttle window / client cache TTL does not refetch...
    await act(async () => { await latest().refreshAll(); });
    expect(callsFor("force-A")).toHaveLength(1);

    // ...a forced one does, with fresh=1, and its result is applied.
    let forced: Promise<void> = Promise.resolve();
    act(() => { forced = latest().refreshAll({ force: true }); });
    await waitFor(() => expect(callsFor("force-A")).toHaveLength(2));
    expect(callsFor("force-A")[1].config.params).toMatchObject({ fresh: 1 });
    await act(async () => {
      callsFor("force-A")[1].resolve(summaryResponse("BTCUSDT", 3));
      await forced;
    });
    expect(latest().positions[0].size).toBe(3);
  });

  // TA-030: a failed refresh must surface an error, not wipe the lists to "no positions".
  it("surfaces a failed summary as an error and keeps the last good data", async () => {
    const { callsFor } = mockApi();
    const a = binanceAccount("error-A");

    render(<Harness account={a} />);
    await waitFor(() => expect(callsFor("error-A")).toHaveLength(1));
    await act(async () => callsFor("error-A")[0].resolve(summaryResponse("BTCUSDT")));

    let forced: Promise<void> = Promise.resolve();
    act(() => { forced = latest().refreshAll({ force: true }); });
    await waitFor(() => expect(callsFor("error-A")).toHaveLength(2));
    await act(async () => {
      callsFor("error-A")[1].resolve({ data: { success: false, error: "Binance timeout" } } as AxiosResponse);
      await forced;
    });

    expect(latest().error).toBe("Binance timeout");
    expect(latest().positions.map((p) => p.symbol)).toEqual(["BTCUSDT"]);
  });

  // TA-061 / TA-062: Upstox orders and funds used the wrong field names
  it("maps Upstox order-book and funds fields, listing only working orders", async () => {
    vi.spyOn(api, "get").mockImplementation((async (url: string) => {
      if (url === "/positions") return { data: { success: true, data: [] } };
      if (url === "/orders") {
        return {
          data: {
            success: true,
            data: [
              { order_id: "U1", trading_symbol: "RELIANCE", transaction_type: "BUY", order_type: "LIMIT",
                quantity: 5, price: 2500, status: "open", order_timestamp: "2026-11-29 10:00:00" },
              { order_id: "U2", trading_symbol: "INFY", transaction_type: "SELL", order_type: "SL-M",
                quantity: 2, price: 0, trigger_price: 1500, status: "trigger pending" },
              { order_id: "U3", trading_symbol: "TCS", transaction_type: "BUY", order_type: "MARKET",
                quantity: 1, price: 0, status: "complete" },
              { order_id: "U4", trading_symbol: "TCS", transaction_type: "BUY", order_type: "LIMIT",
                quantity: 1, price: 1, status: "rejected" },
            ],
          },
        };
      }
      if (String(url).startsWith("/funds")) {
        return { data: { success: true, funds: { availableBalance: "12345.50", totalBalance: "20000" } } };
      }
      return { data: { success: false } };
    }) as unknown as typeof api.get);

    const upstox = { _id: "upstox-1", accountName: "U", accountType: "upstox", isActive: true } as TradingAccount;
    render(<Harness account={upstox} symbol="RELIANCE" />);

    await waitFor(() => expect(latest().orders).toHaveLength(2));
    expect(latest().orders.map((o) => [o.id, o.symbol, o.transactionType, o.orderType, o.status])).toEqual([
      ["U1", "RELIANCE", "BUY", "LIMIT", "OPEN"],
      ["U2", "INFY", "SELL", "SL-M", "TRIGGER_PENDING"],
    ]);
    expect(latest().orders[1].stopPrice).toBe(1500);
    await waitFor(() => expect(latest().accountDetails?.availableBalance).toBe(12345.5));
    expect(latest().accountDetails?.equity).toBe(20000);
  });
});
