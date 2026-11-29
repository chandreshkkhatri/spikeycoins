"use client";

import { useAuth } from "@/contexts/auth-context";
import binanceWebSocketService from "@/lib/binance-websocket";
import { upstoxWebSocket } from "@/lib/upstox-websocket";
import { getApiUrl } from "@/lib/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type WatchlistItem,
  type WatchlistProps,
  type WatchlistInfo,
  type ContextMenuState,
  type SortConfig,
  getStoredWatchlistSettings,
  saveWatchlistSettings,
  getStoredWatchlistPrices,
  saveWatchlistPrices,
} from "./watchlist-types";

const SYSTEM_BINANCE_WATCHLIST = { id: "system-binance-futures", name: "Binance Futures" } as const;

export function useWatchlist({
  selectedAccount,
  marketType = "binance-futures",
  initialSymbol,
}: WatchlistProps) {
  const { user, getAccessToken } = useAuth();

  // Helper to get auth headers for API calls
  const getAuthHeaders = useCallback((): HeadersInit => {
    const headers: HeadersInit = { "Content-Type": "application/json" };
    const token = getAccessToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return headers;
  }, [getAccessToken]);

  const storedWatchlistSettings = useMemo(
    () => getStoredWatchlistSettings(),
    []
  );
  const requestedSymbol = initialSymbol?.toUpperCase().replace(/[^A-Z0-9]/g, "") || "";
  const [watchlistItems, setWatchlistItems] = useState<WatchlistItem[]>([]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [watchlistItemsData, setWatchlistItemsData] = useState<any[]>([]);
  const [selectedSymbol, setSelectedSymbol] = useState<string>(
    requestedSymbol || storedWatchlistSettings?.lastSelectedSymbol || ""
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [watchlistSymbols, setWatchlistSymbols] = useState<string[]>([]);
  const [watchlists, setWatchlists] = useState<WatchlistInfo[]>([]);
  // Watchlist selection is scoped to the account it was made for (TA-021). Keeping a bare id
  // across account switches carried e.g. "system-binance-futures" into an Upstox account, or
  // account A's custom list into account B (where adds were written to A's list).
  const accountId = selectedAccount?._id ?? null;
  const accountType = selectedAccount?.accountType ?? null;
  // What the user picked (null = the account's default list)
  const [watchlistSelection, setWatchlistSelection] = useState<{
    accountId: string | null;
    id: string | null;
    name: string;
  }>({ accountId: null, id: null, name: "Default Watchlist" });
  // What the server resolved for the last completed fetch (e.g. the default list's real id)
  const [resolvedWatchlist, setResolvedWatchlist] = useState<{
    accountId: string | null;
    id: string | null;
    name: string;
  } | null>(null);
  const selectionForAccount =
    watchlistSelection.accountId === accountId ? watchlistSelection : null;
  // Drives fetching. On Binance the default is the system list; using that constant (rather
  // than null, later replaced by the resolved id) avoids a second fetch on mount (TA-026).
  const requestedWatchlistId =
    selectionForAccount?.id ?? (accountType === "binance" ? SYSTEM_BINANCE_WATCHLIST.id : null);
  const resolvedForAccount = resolvedWatchlist?.accountId === accountId ? resolvedWatchlist : null;
  const currentWatchlistId = resolvedForAccount?.id ?? requestedWatchlistId;
  const currentWatchlistName =
    resolvedForAccount?.name ??
    selectionForAccount?.name ??
    (accountType === "binance" ? SYSTEM_BINANCE_WATCHLIST.name : "Default Watchlist");
  const [showWatchlistDropdown, setShowWatchlistDropdown] = useState(false);
  const [showSymbolSearchModal, setShowSymbolSearchModal] = useState(false);
  const [isMobileWatchlistOpen, setIsMobileWatchlistOpen] = useState(false);
  const [addAnchorRect, setAddAnchorRect] = useState<{
    top: number;
    left: number;
    bottom: number;
    right: number;
    width: number;
    height: number;
  } | null>(null);
  const [showCreateWatchlistModal, setShowCreateWatchlistModal] =
    useState(false);
  const [newWatchlistName, setNewWatchlistName] = useState("");
  const [success, setSuccess] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const searchContainerRef = useRef<HTMLDivElement>(null);

  // Context menu state for right-click "Add to" functionality
  const [contextMenu, setContextMenu] = useState<ContextMenuState>({
    symbol: "",
    x: 0,
    y: 0,
    open: false,
  });

  const closeContextMenu = useCallback(() => {
    setContextMenu((prev) => ({ ...prev, open: false }));
  }, []);

  // Close context menu on Escape key or click outside
  useEffect(() => {
    if (!contextMenu.open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeContextMenu();
    };
    const handleClickOutside = () => closeContextMenu();

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("click", handleClickOutside);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("click", handleClickOutside);
    };
  }, [contextMenu.open, closeContextMenu]);

  // Handle click outside search to close it
  useEffect(() => {
    if (!isSearchOpen) return;

    const handleClickOutside = (event: MouseEvent) => {
      if (
        searchContainerRef.current &&
        !searchContainerRef.current.contains(event.target as Node)
      ) {
        setIsSearchOpen(false);
        setSearchQuery("");
      }
    };

    document.addEventListener("click", handleClickOutside);
    return () => document.removeEventListener("click", handleClickOutside);
  }, [isSearchOpen]);

  const [sortConfig, setSortConfig] = useState<SortConfig>({
    key: storedWatchlistSettings?.sortKey || "symbol",
    direction: storedWatchlistSettings?.sortDirection || "asc",
  });

  // Persist sort + symbol settings to localStorage
  useEffect(() => {
    saveWatchlistSettings({
      sortKey: sortConfig.key,
      sortDirection: sortConfig.direction,
      lastSelectedSymbol: selectedSymbol || undefined,
    });
  }, [sortConfig, selectedSymbol]);

  // Persist watchlist prices/data to localStorage
  useEffect(() => {
    if (!selectedAccount || watchlistItems.length === 0) return;

    const timeoutId = setTimeout(() => {
      saveWatchlistPrices(selectedAccount._id, watchlistItems);
    }, 2000); // Debounce save every 2 seconds

    return () => clearTimeout(timeoutId);
  }, [watchlistItems, selectedAccount]);

  // Ensure selected symbol stays valid based on available symbols
  useEffect(() => {
    if (watchlistSymbols.length === 0) return;

    // First priority: check if currently selected symbol is valid
    if (selectedSymbol && watchlistSymbols.includes(selectedSymbol)) {
      return;
    }

    // A URL-selected instrument can be inspected before it is saved.
    if (requestedSymbol && selectedSymbol === requestedSymbol) {
      return;
    }

    const storedSymbol = storedWatchlistSettings?.lastSelectedSymbol;
    const nextSymbol =
      storedSymbol && watchlistSymbols.includes(storedSymbol)
        ? storedSymbol
        : watchlistSymbols[0];
    const update = window.setTimeout(() => setSelectedSymbol(nextSymbol), 0);
    return () => window.clearTimeout(update);
  }, [requestedSymbol, selectedSymbol, storedWatchlistSettings, watchlistSymbols]);

  // Pending updates buffer for throttling
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pendingUpdatesRef = useRef<Map<string, any>>(new Map());

  const currentPrice =
    watchlistItems.find((item) => item.symbol === selectedSymbol)?.lastPrice ||
    0;

  // Binance price subscriptions owned by this hook (it is the only consumer of the service).
  // Every symbol gets the same handler, including symbols added later (TA-022), and the
  // set is released when the list changes, so callbacks no longer pile up (TA-027).
  const binanceSubscriptionsRef = useRef<Set<string>>(new Set());
  // Account whose list is currently shown; another account's symbols are cleared on switch
  const listAccountIdRef = useRef<string | null>(null);
  const onBinancePrice = useCallback(
    (priceUpdate: { symbol?: string }) => {
      if (priceUpdate.symbol) {
        pendingUpdatesRef.current.set(priceUpdate.symbol.toLowerCase(), priceUpdate);
      }
    },
    []
  );
  const subscribeBinance = useCallback(
    (symbol: string) => {
      const key = symbol.toLowerCase();
      if (binanceSubscriptionsRef.current.has(key)) return;
      binanceSubscriptionsRef.current.add(key);
      binanceWebSocketService.subscribe(key, onBinancePrice);
    },
    [onBinancePrice]
  );
  const unsubscribeBinance = useCallback((symbol: string) => {
    const key = symbol.toLowerCase();
    binanceSubscriptionsRef.current.delete(key);
    binanceWebSocketService.unsubscribe(key);
  }, []);

  // The socket belongs to the account (and Binance segment) it was opened for. Disconnect
  // whenever those change; the old one-run-late flag left the Binance socket open after
  // switching to Upstox and kept the old segment after a spot/futures switch (TA-027).
  const binanceSegment = marketType === "binance-futures" ? "usdm" : "spot";
  useEffect(() => {
    const subscriptions = binanceSubscriptionsRef.current; // stable Set, never reassigned
    return () => {
      if (accountType === "binance") {
        subscriptions.clear();
        binanceWebSocketService.disconnect();
      } else if (accountType === "upstox") {
        upstoxWebSocket.disconnect();
      }
    };
  }, [accountId, accountType, binanceSegment]);

  // Fetch watchlist symbols from database when account changes
  useEffect(() => {
    // Responses from a superseded run (account/watchlist/market changed) are discarded (TA-026)
    let cancelled = false;
    const subscriptions = binanceSubscriptionsRef.current; // stable Set, never reassigned
    pendingUpdatesRef.current.clear();

    const fetchWatchlistSymbols = async () => {
      if (!selectedAccount) {
        setLoading(false);
        return;
      }

      try {
        setLoading(true);
        setError(null);
        // Never show the previous account's list while the new one loads. (Switching between
        // watchlists of the same account keeps the old list visible until the new one arrives.)
        if (listAccountIdRef.current !== selectedAccount._id) {
          listAccountIdRef.current = selectedAccount._id;
          setWatchlistItems([]);
          setWatchlistSymbols([]);
          setWatchlistItemsData([]);
        }

        const isSystemRequest = requestedWatchlistId?.startsWith("system-") ?? false;

        const userWlUrl =
          !isSystemRequest && requestedWatchlistId
            ? getApiUrl(
                `/api/watchlist/symbols?accountId=${selectedAccount._id}&marketType=${marketType}&watchlistId=${requestedWatchlistId}`
              )
            : getApiUrl(
                `/api/watchlist/symbols?accountId=${
                  selectedAccount._id
                }&marketType=${marketType}${isSystemRequest ? "&noCreate=true" : ""}`
              );

        const userRes = await fetch(userWlUrl, { headers: getAuthHeaders() });
        if (cancelled) return;
        if (!userRes.ok) {
          const errorBody = await userRes.text();
          throw new Error(
            `Watchlist API ${userRes.status}: ${
              errorBody || userRes.statusText || "Unknown error"
            }`
          );
        }
        const userData = await userRes.json();
        if (cancelled) return;

        let finalWatchlists = userData.watchlists || [];
        let finalSymbols = userData.symbols || [];
        let finalItems = userData.items || [];
        // The API returns watchlistId/watchlistName at the top level (TA-029)
        let finalCurrentId: string | null = userData.watchlistId ?? null;
        let finalCurrentName: string | null = userData.watchlistName ?? null;

        if (selectedAccount.accountType === "binance") {
          const systemWl = {
            id: "system-binance-futures",
            name: "Binance Futures",
            isDefault: false,
            isSystem: true,
          };
          finalWatchlists = [systemWl, ...finalWatchlists];

          if (isSystemRequest) {
            try {
              const sysRes = await fetch(
                getApiUrl("/api/watchlist/system/binance-futures"),
                { headers: getAuthHeaders() }
              );
              const sysData = await sysRes.json();
              if (cancelled) return;
              if (sysData.success) {
                finalSymbols = sysData.symbols;
                finalItems = sysData.items;
                finalCurrentId =
                  sysData.watchlistId || "system-binance-futures";
                finalCurrentName = sysData.watchlistName || "Binance Futures";
              }
            } catch (sysErr) {
              console.error("Failed to fetch system watchlist", sysErr);
            }
          }
        }

        if (userData.success) {
          setWatchlists(finalWatchlists);

          if (isSystemRequest) {
            setResolvedWatchlist({
              accountId: selectedAccount._id,
              id: finalCurrentId || SYSTEM_BINANCE_WATCHLIST.id,
              name: finalCurrentName || SYSTEM_BINANCE_WATCHLIST.name,
            });
          } else if (finalCurrentId) {
            setResolvedWatchlist({
              accountId: selectedAccount._id,
              id: finalCurrentId,
              name: finalCurrentName || "Default Watchlist",
            });
          }

          if (finalSymbols.length > 0) {
            setWatchlistSymbols(finalSymbols);
            setWatchlistItemsData(finalItems);

            const cachedPrices = selectedAccount
              ? getStoredWatchlistPrices(selectedAccount._id)
              : null;

            const initialData: WatchlistItem[] = finalSymbols.map(
              (symbol: string) => {
                const cached = cachedPrices ? cachedPrices[symbol] : null;
                if (cached && cached.lastPrice > 0) {
                  return cached;
                }

                return {
                  symbol,
                  lastPrice: 0,
                  priceChange: 0,
                  priceChangePercent: 0,
                  volume: 0,
                  high24h: 0,
                  low24h: 0,
                };
              }
            );

            setWatchlistItems(initialData);

            if (selectedAccount?.accountType === "binance") {
              try {
                const pricesRes = await fetch(getApiUrl("/api/prices"));
                const pricesData = await pricesRes.json();
                if (cancelled) return;
                if (pricesData.success && pricesData.prices) {
                  setWatchlistItems((prev) =>
                    prev.map((item) => {
                      const cached = pricesData.prices[item.symbol];
                      if (cached) {
                        return {
                          ...item,
                          lastPrice: cached.lastPrice || 0,
                          priceChange: cached.priceChange || 0,
                          priceChangePercent: cached.priceChangePercent || 0,
                          volume: cached.volume || 0,
                          high24h: cached.high || 0,
                          low24h: cached.low || 0,
                        };
                      }
                      return item;
                    })
                  );
                }
              } catch {
                // Ignore pricing cache failures
              }
            }

            if (selectedAccount?.accountType === "binance") {
              // Register callbacks independently of the connect result: the service routes
              // messages by symbol once (re)connected. Waiting on connect() meant a failed
              // first attempt left every symbol without a callback, even after reconnecting.
              finalSymbols.forEach((symbol: string) => subscribeBinance(symbol));
              binanceWebSocketService.connect(binanceSegment, false).catch((err) => {
                console.error("Failed to connect to Binance WebSocket:", err);
              });
            } else if (selectedAccount?.accountType === "upstox") {
              upstoxWebSocket.connect(
                finalSymbols,
                (priceUpdate) => {
                  if (priceUpdate.symbol) {
                    pendingUpdatesRef.current.set(
                      priceUpdate.symbol,
                      priceUpdate
                    );
                  }
                },
                { accountId: selectedAccount._id, mode: "ltpc" }
              );
            }
          } else {
            setWatchlistItems([]);
            setWatchlistSymbols([]);
          }
        }

        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        console.error("Failed to fetch watchlist symbols:", err);
        setError(
          err instanceof Error ? err.message : "Failed to load watchlist data"
        );
        setWatchlistItems([]);
        setLoading(false);
      }
    };

    fetchWatchlistSymbols();

    return () => {
      cancelled = true;
      // Release this run's price subscriptions; the next run subscribes its own list
      subscriptions.forEach((symbol) => binanceWebSocketService.unsubscribe(symbol));
      subscriptions.clear();
    };
    // Keyed on primitives: a re-created but equal account object must not refetch
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId, accountType, marketType, requestedWatchlistId]);

  // Throttled update effect - optimized with requestAnimationFrame batching
  useEffect(() => {
    let rafId: number | null = null;
    let lastUpdate = 0;
    const minInterval = 500;

    const processUpdates = () => {
      const now = performance.now();
      if (
        now - lastUpdate < minInterval ||
        pendingUpdatesRef.current.size === 0
      ) {
        rafId = requestAnimationFrame(processUpdates);
        return;
      }

      lastUpdate = now;
      setWatchlistItems((prev) => {
        const itemMap = new Map(
          prev.map((item) => [item.symbol.toLowerCase(), item])
        );
        let hasChanges = false;

        pendingUpdatesRef.current.forEach((update, symbolKey) => {
          const normalizedKey = symbolKey.toLowerCase();
          const item = itemMap.get(normalizedKey);

          if (item) {
            hasChanges = true;
            const newItem = { ...item };

            if (typeof update.lastPrice === "string") {
              newItem.lastPrice = parseFloat(update.lastPrice || "0");
              newItem.priceChange = parseFloat(update.priceChange || "0");
              newItem.priceChangePercent = parseFloat(
                update.priceChangePercent || "0"
              );
              newItem.volume = parseFloat(update.volume || "0");
              newItem.high24h = parseFloat(update.high || "0");
              newItem.low24h = parseFloat(update.low || "0");
            } else {
              newItem.lastPrice = update.lastPrice;
              newItem.priceChange = update.priceChange;
              newItem.priceChangePercent = update.priceChangePercent;
              newItem.volume = update.volume;
              newItem.high24h = update.high24h;
              newItem.low24h = update.low24h;
            }

            itemMap.set(normalizedKey, newItem);
          }
        });

        pendingUpdatesRef.current.clear();
        return hasChanges ? Array.from(itemMap.values()) : prev;
      });

      rafId = requestAnimationFrame(processUpdates);
    };

    rafId = requestAnimationFrame(processUpdates);

    return () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
    };
  }, []);

  const handleSort = (key: keyof WatchlistItem) => {
    setSortConfig((current) => ({
      key,
      direction:
        current.key === key && current.direction === "asc" ? "desc" : "asc",
    }));
  };

  const sortedWatchlistItems = useMemo(() => {
    const items = [...watchlistItems];
    items.sort((a, b) => {
      let aValue: number | string;
      let bValue: number | string;

      if (sortConfig.key === "volume") {
        aValue = a.volume * a.lastPrice;
        bValue = b.volume * b.lastPrice;
      } else {
        aValue = a[sortConfig.key];
        bValue = b[sortConfig.key];
      }

      if (aValue < bValue) return sortConfig.direction === "asc" ? -1 : 1;
      if (aValue > bValue) return sortConfig.direction === "asc" ? 1 : -1;
      return 0;
    });
    return items;
  }, [watchlistItems, sortConfig]);

  const filteredWatchlistItems = useMemo(() => {
    if (!searchQuery.trim()) return sortedWatchlistItems;
    const query = searchQuery.toLowerCase().trim();
    return sortedWatchlistItems.filter((item) =>
      item.symbol.toLowerCase().includes(query)
    );
  }, [sortedWatchlistItems, searchQuery]);

  const addSymbol = async (item: {
    symbol: string;
    name?: string;
    exchange?: string;
    token?: string;
    segment?: string;
    instrument_type?: string;
    isin?: string;
  }) => {
    if (watchlistSymbols.includes(item.symbol)) {
      setError(`${item.symbol} is already in your watchlist`);
      setTimeout(() => setError(null), 3000);
      return;
    }

    const newSymbols = [...watchlistSymbols, item.symbol];
    setWatchlistSymbols(newSymbols);

    setWatchlistItems((prev) => [
      ...prev,
      {
        symbol: item.symbol,
        lastPrice: 0,
        priceChange: 0,
        priceChangePercent: 0,
        volume: 0,
        high24h: 0,
        low24h: 0,
      },
    ]);

    if (!selectedSymbol) {
      setSelectedSymbol(item.symbol);
    }

    if (selectedAccount) {
      try {
        const currentItems =
          watchlistItemsData.length > 0
            ? watchlistItemsData
            : watchlistItems.map((wi) => ({
                symbol: wi.symbol,
              }));

        const newItems = [
          ...currentItems,
          {
            symbol: item.symbol,
            name: item.name,
            exchange: item.exchange,
            token: item.token,
            segment: item.segment,
            instrument_type: item.instrument_type,
            isin: item.isin,
          },
        ];

        setWatchlistItemsData(newItems);

        const body: {
          accountId: string;
          marketType: string;
          symbol?: string;
          watchlistId?: string;
          items?: unknown[];
        } = {
          accountId: selectedAccount._id,
          marketType,
          symbol: item.symbol,
        };

        if (currentWatchlistId) {
          body.watchlistId = currentWatchlistId;
        }

        const response = await fetch(getApiUrl("/api/watchlist/symbols"), {
          method: "POST",
          headers: getAuthHeaders(),
          body: JSON.stringify(body),
        });

        if (!response.ok) {
          throw new Error("Failed to save symbol to watchlist");
        }

        if (selectedAccount.accountType === "binance") {
          subscribeBinance(item.symbol); // real price handler, not a no-op (TA-022)
        } else if (selectedAccount.accountType === "upstox") {
          upstoxWebSocket.addSymbol(item.symbol);
        }
      } catch (err) {
        console.error("Failed to add symbol to watchlist:", err);
        setError("Failed to add symbol to watchlist");
        setWatchlistSymbols((prev) => prev.filter((s) => s !== item.symbol));
        setWatchlistItems((prev) =>
          prev.filter((wi) => wi.symbol !== item.symbol)
        );
      }
    }
  };

  const removeSymbol = async (symbol: string) => {
    // Snapshot for rollback if the server rejects the removal
    const prevItems = watchlistItems;
    const prevSymbols = watchlistSymbols;
    const prevItemsData = watchlistItemsData;
    const prevSelected = selectedSymbol;

    setWatchlistItems((prev) => prev.filter((item) => item.symbol !== symbol));
    setWatchlistSymbols((prev) => prev.filter((s) => s !== symbol));
    setWatchlistItemsData((prev) => prev.filter((item) => item.symbol !== symbol));

    if (selectedSymbol === symbol && watchlistItems.length > 1) {
      setSelectedSymbol(
        watchlistItems.find((item) => item.symbol !== symbol)?.symbol || ""
      );
    }

    if (!selectedAccount) return;

    try {
      // Use the dedicated DELETE endpoint. The old code POSTed the remaining items to the
      // add-symbol route, which requires `symbol` and always answered 400, so removals
      // silently reappeared on reload (TA-020).
      const params = new URLSearchParams({ symbol });
      if (currentWatchlistId) {
        params.set("watchlistId", currentWatchlistId);
      } else {
        params.set("accountId", selectedAccount._id);
        params.set("marketType", marketType);
      }

      const response = await fetch(
        getApiUrl(`/api/watchlist/symbols?${params.toString()}`),
        { method: "DELETE", headers: getAuthHeaders() }
      );
      if (!response.ok) {
        throw new Error(`Failed to remove symbol (HTTP ${response.status})`);
      }

      if (selectedAccount.accountType === "binance") {
        unsubscribeBinance(symbol);
      } else if (selectedAccount.accountType === "upstox") {
        upstoxWebSocket.removeSymbol(symbol);
      }
    } catch (err) {
      console.error("Failed to remove symbol from watchlist:", err);
      setError("Failed to remove symbol from watchlist");
      setWatchlistItems(prevItems);
      setWatchlistSymbols(prevSymbols);
      setWatchlistItemsData(prevItemsData);
      setSelectedSymbol(prevSelected);
    }
  };

  const switchWatchlist = useCallback(
    (watchlistId: string, watchlistName: string) => {
      setWatchlistSelection({ accountId, id: watchlistId, name: watchlistName });
      setShowWatchlistDropdown(false);
    },
    [accountId]
  );

  const handleOrderPlaced = useCallback(() => {}, []);

  const handleContextMenu = useCallback(
    (symbol: string, x: number, y: number) => {
      setContextMenu({ symbol, x, y, open: true });
    },
    []
  );

  const handleSelectSymbol = useCallback(
    (symbol: string) => {
      setSelectedSymbol(symbol);
      setIsMobileWatchlistOpen(false);
      if (isSearchOpen) {
        setIsSearchOpen(false);
        setSearchQuery("");
      }
    },
    [isSearchOpen]
  );

  const createWatchlist = async () => {
    if (!selectedAccount || !newWatchlistName.trim() || !user?._id) return;

    try {
      const response = await fetch(getApiUrl("/api/watchlist"), {
        method: "POST",
        headers: getAuthHeaders(),
        body: JSON.stringify({
          userId: user._id,
          accountId: selectedAccount._id,
          name: newWatchlistName.trim(),
          marketType,
          symbols: [],
        }),
      });

      if (!response.ok) {
        const errorText = await response.text();
        console.error("Create watchlist failed:", response.status, errorText);
        throw new Error("Failed to create watchlist");
      }

      const data = await response.json();
      if (data.success) {
        setWatchlists((prev) => [
          ...prev,
          {
            id: data.watchlist._id,
            name: data.watchlist.name,
            isDefault: false,
          },
        ]);
        switchWatchlist(data.watchlist._id, data.watchlist.name);
        setShowCreateWatchlistModal(false);
        setNewWatchlistName("");
      }
    } catch (err) {
      console.error("Failed to create watchlist:", err);
      setError("Failed to create watchlist");
    }
  };

  const deleteWatchlist = async (watchlistId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm("Are you sure you want to delete this watchlist?")) return;

    try {
      const response = await fetch(
        getApiUrl(
          `/api/watchlist/${watchlistId}?accountId=${selectedAccount?._id}`
        ),
        {
          method: "DELETE",
          headers: getAuthHeaders(),
        }
      );

      if (!response.ok) {
        throw new Error("Failed to delete watchlist");
      }

      const data = await response.json();
      if (data.success) {
        setWatchlists((prev) => prev.filter((wl) => wl.id !== watchlistId));
        setSuccess("Watchlist deleted successfully");
        setTimeout(() => setSuccess(null), 3000);

        // Fallback to default user watchlist
        const remaining = watchlists.filter((wl) => wl.id !== watchlistId);
        const defaultWl = remaining.find((wl) => !wl.isSystem) || remaining[0];

        if (defaultWl) {
          switchWatchlist(defaultWl.id, defaultWl.name);
        } else if (selectedAccount?.accountType === "binance") {
          switchWatchlist("system-binance-futures", "Binance Futures");
        } else {
          setWatchlistSelection({ accountId, id: null, name: "Default Watchlist" });
          setResolvedWatchlist(null);
          setWatchlistSymbols([]);
          setWatchlistItems([]);
        }
      }
    } catch (err) {
      console.error("Failed to delete watchlist:", err);
      setError("Failed to delete watchlist");
    }
  };

  return {
    watchlistItems,
    watchlistItemsData,
    selectedSymbol,
    setSelectedSymbol,
    loading,
    error,
    setError,
    watchlistSymbols,
    watchlists,
    currentWatchlistId,
    currentWatchlistName,
    showWatchlistDropdown,
    setShowWatchlistDropdown,
    showSymbolSearchModal,
    setShowSymbolSearchModal,
    isMobileWatchlistOpen,
    setIsMobileWatchlistOpen,
    addAnchorRect,
    setAddAnchorRect,
    showCreateWatchlistModal,
    setShowCreateWatchlistModal,
    newWatchlistName,
    setNewWatchlistName,
    success,
    setSuccess,
    searchQuery,
    setSearchQuery,
    isSearchOpen,
    setIsSearchOpen,
    searchContainerRef,
    contextMenu,
    closeContextMenu,
    sortConfig,
    currentPrice,
    handleSort,
    sortedWatchlistItems,
    filteredWatchlistItems,
    addSymbol,
    removeSymbol,
    switchWatchlist,
    handleOrderPlaced,
    handleContextMenu,
    handleSelectSymbol,
    createWatchlist,
    deleteWatchlist,
    getAuthHeaders,
  };
}
