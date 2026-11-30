import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHookWithProviders, waitFor, seedAccessToken, act } from "@/__tests__/test-utils";
import { useWatchlist } from "./useWatchlist";
import { server } from "@/__tests__/msw/server";
import { http, HttpResponse, delay } from "msw";
import binanceWebSocketService from "@/lib/binance-websocket";
import { upstoxWebSocket } from "@/lib/upstox-websocket";

const mockBinanceAccount = {
  _id: "acc-binance",
  accountName: "My Binance",
  accountType: "binance" as const,
  isActive: true,
};

const mockUpstoxAccount = {
  _id: "acc-upstox",
  accountName: "My Upstox",
  accountType: "upstox" as const,
  isActive: true,
};

const mockAccounts = [mockBinanceAccount, mockUpstoxAccount];

describe("useWatchlist integration", () => {
  it("should fetch symbols, load initial watchlist items, and carry the auth header", async () => {
    seedAccessToken("test-jwt-token");

    let capturedHeaders: Headers | null = null;
    server.use(
      http.get("*/api/watchlist/symbols", ({ request }) => {
        capturedHeaders = request.headers;
        return HttpResponse.json({
          success: true,
          symbols: ["BTCUSDT", "ETHUSDT"],
          items: [],
          watchlistId: "wl-123",
          watchlistName: "Default",
          watchlists: [{ id: "wl-123", name: "Default" }]
        });
      })
    );

    const { result } = renderHookWithProviders(() =>
      useWatchlist({
        selectedAccount: mockUpstoxAccount,
        accounts: mockAccounts,
        marketType: "upstox-equity"
      })
    );

    // Initial loading state
    expect(result.current.loading).toBe(true);

    // Wait for the fetch effect to complete
    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.error).toBeNull();
    expect(result.current.watchlistSymbols).toEqual(["BTCUSDT", "ETHUSDT"]);
    expect(result.current.watchlistItems).toHaveLength(2);
    expect(result.current.currentWatchlistId).toBe("wl-123");

    // Verify authentication headers
    expect(capturedHeaders).not.toBeNull();
    expect(capturedHeaders!.get("Authorization")).toBe("Bearer test-jwt-token");

    // Verify WebSocket subscription on mount
    expect(upstoxWebSocket.connect).toHaveBeenCalled();
  });

  it("should load the Binance system watchlist when currentWatchlistId is null and accountType is binance", async () => {
    const { result } = renderHookWithProviders(() =>
      useWatchlist({
        selectedAccount: mockBinanceAccount,
        accounts: mockAccounts,
        marketType: "binance-futures"
      })
    );

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.currentWatchlistId).toBe("system-binance-futures");
    expect(result.current.currentWatchlistName).toBe("Binance Futures");
    expect(result.current.watchlistSymbols).toEqual(["BTCUSDT", "ETHUSDT", "SOLUSDT"]);

    // Verify Binance websocket connection
    expect(binanceWebSocketService.connect).toHaveBeenCalled();
  });

  it("should preserve a Terminal URL symbol before it is added to the watchlist", async () => {
    const { result } = renderHookWithProviders(() =>
      useWatchlist({
        selectedAccount: mockBinanceAccount,
        accounts: mockAccounts,
        marketType: "binance-futures",
        initialSymbol: "doge/usdt",
      })
    );

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.selectedSymbol).toBe("DOGEUSDT");
    expect(result.current.watchlistSymbols).not.toContain("DOGEUSDT");
  });

  it("should optimistically add a symbol and then roll back if backend persistence fails", async () => {
    // Intercept POST /api/watchlist/symbols to return error with a delay
    server.use(
      http.post("*/api/watchlist/symbols", async () => {
        await delay(100);
        return HttpResponse.json({ error: "DB Error" }, { status: 500 });
      })
    );

    const { result } = renderHookWithProviders(() =>
      useWatchlist({
        selectedAccount: mockBinanceAccount,
        accounts: mockAccounts,
        marketType: "binance-futures"
      })
    );

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    const initialCount = result.current.watchlistSymbols.length;
    expect(result.current.watchlistSymbols).not.toContain("ADAUSDT");

    // Call addSymbol inside act
    act(() => {
      result.current.addSymbol({ symbol: "ADAUSDT", name: "Cardano" });
    });

    // Optimistic insert verification (visible during the 100ms MSW delay)
    expect(result.current.watchlistSymbols).toContain("ADAUSDT");
    expect(result.current.watchlistSymbols.length).toBe(initialCount + 1);

    // Rollback verification (state reverts back to initial because of API failure)
    await waitFor(() => {
      expect(result.current.watchlistSymbols).not.toContain("ADAUSDT");
      expect(result.current.watchlistSymbols.length).toBe(initialCount);
    });

    expect(result.current.error).toBe("Failed to add symbol to watchlist");
  });

  // TA-020: removal must hit the DELETE route with the symbol. The old test asserted the
  // broken POST body (no `symbol`), which the server rejects with 400.
  it("should remove a symbol locally and persist it via DELETE", async () => {
    let deleteUrl: URL | null = null;
    server.use(
      http.delete("*/api/watchlist/symbols", ({ request }) => {
        deleteUrl = new URL(request.url);
        return HttpResponse.json({ success: true, symbols: ["ETHUSDT"] });
      })
    );

    const { result } = renderHookWithProviders(() =>
      useWatchlist({
        selectedAccount: mockBinanceAccount,
        accounts: mockAccounts,
        marketType: "binance-futures"
      })
    );

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    expect(result.current.watchlistSymbols).toContain("BTCUSDT");

    await act(async () => {
      await result.current.removeSymbol("BTCUSDT");
    });

    expect(result.current.watchlistSymbols).not.toContain("BTCUSDT");
    expect(deleteUrl).not.toBeNull();
    const url = deleteUrl as unknown as URL;
    expect(url.searchParams.get("symbol")).toBe("BTCUSDT");
    expect(
      url.searchParams.get("watchlistId") ?? url.searchParams.get("accountId")
    ).toBeTruthy();
    expect(result.current.error).toBeNull();
  });

  it("should roll back a removal the server rejects", async () => {
    server.use(
      http.delete("*/api/watchlist/symbols", () =>
        HttpResponse.json({ error: "boom" }, { status: 500 })
      )
    );

    const { result } = renderHookWithProviders(() =>
      useWatchlist({
        selectedAccount: mockBinanceAccount,
        accounts: mockAccounts,
        marketType: "binance-futures"
      })
    );

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });
    const before = [...result.current.watchlistSymbols];
    expect(before).toContain("BTCUSDT");

    await act(async () => {
      await result.current.removeSymbol("BTCUSDT");
    });

    expect(result.current.watchlistSymbols).toEqual(before);
    expect(result.current.error).toBe("Failed to remove symbol from watchlist");
  });

  it("should sort and filter watchlist items correctly", async () => {
    const { result } = renderHookWithProviders(() =>
      useWatchlist({
        selectedAccount: mockBinanceAccount,
        accounts: mockAccounts,
        marketType: "binance-futures"
      })
    );

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    // Default sorting is by symbol ascending
    expect(result.current.filteredWatchlistItems[0].symbol).toBe("BTCUSDT");
    expect(result.current.filteredWatchlistItems[1].symbol).toBe("ETHUSDT");
    expect(result.current.filteredWatchlistItems[2].symbol).toBe("SOLUSDT");

    // Toggle sort order for "symbol" (should trigger desc) inside act
    act(() => {
      result.current.handleSort("symbol");
    });
    
    expect(result.current.filteredWatchlistItems[0].symbol).toBe("SOLUSDT");
    expect(result.current.filteredWatchlistItems[1].symbol).toBe("ETHUSDT");
    expect(result.current.filteredWatchlistItems[2].symbol).toBe("BTCUSDT");

    // Filter using searchQuery inside act
    act(() => {
      result.current.setSearchQuery("ET");
    });
    
    expect(result.current.filteredWatchlistItems).toHaveLength(1);
    expect(result.current.filteredWatchlistItems[0].symbol).toBe("ETHUSDT");
  });

  it("should set error and clear items if the symbols api returns non-OK response", async () => {
    server.use(
      http.get("*/api/watchlist/symbols", () => {
        return HttpResponse.json({ error: "Unauthorized" }, { status: 401 });
      })
    );

    const { result } = renderHookWithProviders(() =>
      useWatchlist({
        selectedAccount: mockUpstoxAccount,
        accounts: mockAccounts,
        marketType: "upstox-equity"
      })
    );

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.error).toContain("Watchlist API 401");
    expect(result.current.watchlistItems).toHaveLength(0);
    expect(result.current.watchlistSymbols).toHaveLength(0);
  });
});

// --- Terminal audit regressions: account switches and price subscriptions ---------------
describe("useWatchlist account scoping and subscriptions", () => {
  type HookProps = Parameters<typeof useWatchlist>[0];
  const ws = vi.mocked(binanceWebSocketService);

  beforeEach(() => {
    vi.mocked(ws.connect).mockClear().mockResolvedValue(undefined);
    vi.mocked(ws.disconnect).mockClear();
    vi.mocked(ws.subscribe).mockClear();
    vi.mocked(ws.unsubscribe).mockClear();
    vi.mocked(ws.addSymbol).mockClear();
  });

  function recordSymbolRequests() {
    const urls: URL[] = [];
    server.use(
      http.get("*/api/watchlist/symbols", ({ request }) => {
        const url = new URL(request.url);
        urls.push(url);
        const id = url.searchParams.get("watchlistId");
        return HttpResponse.json({
          success: true,
          symbols: id ? ["XRPUSDT"] : ["RELIANCE"],
          items: [],
          watchlistId: id || "upstox-default",
          watchlistName: id ? "Custom" : "Default",
          watchlists: [],
        });
      })
    );
    return urls;
  }

  const render = (props: HookProps) =>
    renderHookWithProviders((p: HookProps) => useWatchlist(p), { initialProps: props });

  // TA-026: the Binance default used to resolve null -> "system-binance-futures" and refetch
  it("fetches once on mount for a Binance account", async () => {
    const urls = recordSymbolRequests();
    const { result } = render({ selectedAccount: mockBinanceAccount, accounts: mockAccounts, marketType: "binance-futures" });
    await waitFor(() => expect(result.current.loading).toBe(false));
    await new Promise((r) => setTimeout(r, 50));
    expect(urls).toHaveLength(1);
    expect(result.current.currentWatchlistId).toBe("system-binance-futures");
  });

  // TA-021: a custom list picked on account A must not be requested for account B
  it("does not carry a watchlist selection into another account", async () => {
    const urls = recordSymbolRequests();
    const { result, rerender } = render({ selectedAccount: mockBinanceAccount, accounts: mockAccounts, marketType: "binance-futures" });
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.switchWatchlist("custom-on-A", "Custom"));
    await waitFor(() => expect(urls.at(-1)?.searchParams.get("watchlistId")).toBe("custom-on-A"));
    await waitFor(() => expect(result.current.loading).toBe(false));

    rerender({ selectedAccount: mockUpstoxAccount, accounts: mockAccounts, marketType: "upstox-equity" });
    await waitFor(() => expect(urls.at(-1)?.searchParams.get("accountId")).toBe("acc-upstox"));
    await waitFor(() => expect(result.current.loading).toBe(false));

    const upstoxRequest = urls.at(-1)!;
    expect(upstoxRequest.searchParams.get("watchlistId")).toBeNull();
    expect(result.current.currentWatchlistId).toBe("upstox-default");
    expect(result.current.watchlistSymbols).toEqual(["RELIANCE"]);
  });

  // TA-026: a slow response for the previous account must not land under the new one
  it("discards a late watchlist response for the previous account", async () => {
    const held: Array<() => void> = [];
    const releaseBinance = () => held.splice(0).forEach((release) => release());
    let systemCalls = 0;
    server.use(
      http.get("*/api/watchlist/symbols", async ({ request }) => {
        const accountId = new URL(request.url).searchParams.get("accountId");
        if (accountId === "acc-binance") {
          await new Promise<void>((r) => { held.push(r); });
          return HttpResponse.json({ success: true, symbols: ["BTCUSDT"], items: [], watchlists: [] });
        }
        return HttpResponse.json({
          success: true, symbols: ["RELIANCE"], items: [], watchlistId: "u1", watchlistName: "Default", watchlists: [],
        });
      }),
      http.get("*/api/watchlist/system/binance-futures", () => {
        systemCalls++;
        return HttpResponse.json({ success: true, symbols: ["BTCUSDT", "ETHUSDT"], items: [] });
      })
    );
    const { result, rerender } = render({ selectedAccount: mockBinanceAccount, accounts: mockAccounts, marketType: "binance-futures" });
    await waitFor(() => expect(held.length).toBeGreaterThan(0));

    rerender({ selectedAccount: mockUpstoxAccount, accounts: mockAccounts, marketType: "upstox-equity" });
    await waitFor(() => expect(result.current.watchlistSymbols).toEqual(["RELIANCE"]));

    await act(async () => { releaseBinance(); await new Promise((r) => setTimeout(r, 300)); });
    // The released Binance run must stop instead of continuing to the system list
    expect(systemCalls).toBe(0);
    expect(result.current.watchlistSymbols).toEqual(["RELIANCE"]);
  });

  // TA-022 / TA-027 / TA-050
  it("subscribes without waiting for connect, gives added symbols a real handler, and releases subscriptions", async () => {
    vi.mocked(ws.connect).mockRejectedValue(new Error("network down"));
    const { result } = render({ selectedAccount: mockBinanceAccount, accounts: mockAccounts, marketType: "binance-futures" });
    await waitFor(() => expect(result.current.loading).toBe(false));

    // Subscribed even though the first connect failed
    const subscribed = vi.mocked(ws.subscribe).mock.calls.map(([symbol]) => symbol);
    expect(subscribed.length).toBeGreaterThan(0);
    const handler = vi.mocked(ws.subscribe).mock.calls[0][1];

    // A symbol added later shares the same real handler (not the no-op addSymbol)
    await act(async () => { await result.current.addSymbol({ symbol: "ADAUSDT" }); });
    expect(ws.addSymbol).not.toHaveBeenCalled();
    expect(ws.subscribe).toHaveBeenCalledWith("adausdt", handler);
  });

  it("disconnects on account switch but not on a watchlist switch", async () => {
    recordSymbolRequests();
    const { result, rerender } = render({ selectedAccount: mockBinanceAccount, accounts: mockAccounts, marketType: "binance-futures" });
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.switchWatchlist("custom-on-A", "Custom"));
    await waitFor(() => expect(result.current.watchlistSymbols).toEqual(["XRPUSDT"]));
    expect(ws.disconnect).not.toHaveBeenCalled();
    expect(ws.unsubscribe).toHaveBeenCalled(); // previous list released

    rerender({ selectedAccount: mockUpstoxAccount, accounts: mockAccounts, marketType: "upstox-equity" });
    await waitFor(() => expect(ws.disconnect).toHaveBeenCalledTimes(1));
  });

  // TA-024: account switch clears the old list at once; a watchlist switch keeps it while loading
  it("clears another account's list immediately, but keeps the list during a watchlist switch", async () => {
    const held: Array<() => void> = [];
    server.use(
      http.get("*/api/watchlist/symbols", async ({ request }) => {
        const url = new URL(request.url);
        const id = url.searchParams.get("watchlistId");
        if (url.searchParams.get("accountId") === "acc-upstox" || id === "slow-list") {
          await new Promise<void>((r) => { held.push(r); });
        }
        return HttpResponse.json({
          success: true, symbols: id ? ["XRPUSDT"] : ["RELIANCE"], items: [],
          watchlistId: id || "u-default", watchlistName: "W", watchlists: [],
        });
      })
    );
    const { result, rerender } = render({ selectedAccount: mockBinanceAccount, accounts: mockAccounts, marketType: "binance-futures" });
    await waitFor(() => expect(result.current.loading).toBe(false));
    const binanceList = [...result.current.watchlistSymbols];
    expect(binanceList.length).toBeGreaterThan(0);

    act(() => result.current.switchWatchlist("slow-list", "Slow"));
    await waitFor(() => expect(held.length).toBe(1));
    expect(result.current.loading).toBe(true);
    expect(result.current.watchlistSymbols).toEqual(binanceList); // kept while loading
    await act(async () => { held.splice(0).forEach((r) => r()); });
    await waitFor(() => expect(result.current.watchlistSymbols).toEqual(["XRPUSDT"]));

    rerender({ selectedAccount: mockUpstoxAccount, accounts: mockAccounts, marketType: "upstox-equity" });
    await waitFor(() => expect(held.length).toBe(1));
    expect(result.current.watchlistSymbols).toEqual([]); // cleared at once
    await act(async () => { held.splice(0).forEach((r) => r()); });
    await waitFor(() => expect(result.current.watchlistSymbols).toEqual(["RELIANCE"]));
  });
});
