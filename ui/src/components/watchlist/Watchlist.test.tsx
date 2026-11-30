import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { createRef } from "react";
import Watchlist from "./Watchlist";

vi.mock("./TradingWindow", () => ({
  default: () => <div data-testid="trading-window" />,
}));

const noop = () => {};
const hookState = vi.hoisted(() => ({
  loading: false,
  watchlistItems: [] as Array<{ symbol: string; lastPrice: number }>,
}));
vi.mock("./useWatchlist", () => ({
  useWatchlist: () => ({
    watchlistItems: hookState.watchlistItems,
    selectedSymbol: "BTCUSDT",
    setSelectedSymbol: noop,
    loading: hookState.loading,
    error: null,
    setError: noop,
    watchlists: [],
    currentWatchlistId: null,
    currentWatchlistName: "My Watchlist",
    showWatchlistDropdown: false,
    setShowWatchlistDropdown: noop,
    showSymbolSearchModal: false,
    setShowSymbolSearchModal: noop,
    isMobileWatchlistOpen: false,
    setIsMobileWatchlistOpen: noop,
    addAnchorRect: null,
    setAddAnchorRect: noop,
    showCreateWatchlistModal: false,
    setShowCreateWatchlistModal: noop,
    newWatchlistName: "",
    setNewWatchlistName: noop,
    success: null,
    setSuccess: noop,
    searchQuery: "",
    setSearchQuery: noop,
    isSearchOpen: false,
    setIsSearchOpen: noop,
    searchContainerRef: createRef(),
    contextMenu: { symbol: "", x: 0, y: 0, open: false },
    closeContextMenu: noop,
    sortConfig: { key: "symbol", direction: "asc" },
    currentPrice: 50000,
    handleSort: noop,
    filteredWatchlistItems: [],
    addSymbol: noop,
    removeSymbol: noop,
    switchWatchlist: noop,
    handleOrderPlaced: noop,
    handleContextMenu: noop,
    handleSelectSymbol: noop,
    createWatchlist: noop,
    deleteWatchlist: noop,
    getAuthHeaders: () => ({}),
  }),
}));

const account = { _id: "acc-1", accountName: "Main", accountType: "binance" as const, isActive: true };

/** matchMedia stub whose match state can be flipped, notifying subscribers. */
function stubViewport(initialDesktop: boolean) {
  let matches = initialDesktop;
  const listeners = new Set<() => void>();
  const stub = (query: string) => ({
    get matches() { return matches; },
    media: query,
    addEventListener: (_: string, cb: () => void) => listeners.add(cb),
    removeEventListener: (_: string, cb: () => void) => listeners.delete(cb),
  });
  const original = window.matchMedia;
  window.matchMedia = stub as unknown as typeof window.matchMedia;
  restoreMatchMedia = () => { window.matchMedia = original; };
  return (desktop: boolean) => {
    matches = desktop;
    listeners.forEach((cb) => cb());
  };
}

let restoreMatchMedia = () => {};

describe("Watchlist layout", () => {
  afterEach(() => restoreMatchMedia());

  // TA-023: only one TradingWindow (with its pollers, sockets and charts) may be mounted.
  it.each([
    ["desktop", true],
    ["mobile", false],
  ])("mounts exactly one TradingWindow on %s", (_label, desktop) => {
    stubViewport(desktop);
    render(<Watchlist accounts={[account]} selectedAccount={account} />);
    expect(screen.getAllByTestId("trading-window")).toHaveLength(1);
  });

  it("moves the single TradingWindow when the viewport crosses the breakpoint", () => {
    const setDesktop = stubViewport(true);
    render(<Watchlist accounts={[account]} selectedAccount={account} />);
    expect(screen.getAllByTestId("trading-window")).toHaveLength(1);

    act(() => setDesktop(false));
    expect(screen.getAllByTestId("trading-window")).toHaveLength(1);
  });

  // TA-024: reloads used to replace the whole terminal (and unmount the TradingWindow)
  describe("loading states", () => {
    afterEach(() => {
      hookState.loading = false;
      hookState.watchlistItems = [];
    });

    it("keeps the TradingWindow mounted while a watchlist reloads", () => {
      stubViewport(true);
      hookState.loading = true;
      hookState.watchlistItems = [{ symbol: "BTCUSDT", lastPrice: 1 }];
      render(<Watchlist accounts={[account]} selectedAccount={account} />);
      expect(screen.getAllByTestId("trading-window")).toHaveLength(1);
      expect(screen.getByRole("status", { name: "Loading watchlist" })).toBeInTheDocument();
    });

    it("shows the skeleton only when there is nothing to show yet", () => {
      stubViewport(false);
      hookState.loading = true;
      hookState.watchlistItems = [];
      render(<Watchlist accounts={[account]} selectedAccount={account} />);
      expect(screen.queryByTestId("trading-window")).not.toBeInTheDocument();
    });
  });
});
