"use client";

import React, {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useAccount, TradingAccount } from './account-context';
import { useAuth } from './auth-context';
import api from '@/lib/api';
import { toSafeNumber } from '@/lib/number-utils';

// ============================================================================
// Types
// ============================================================================

interface Position {
  id: string;
  symbol: string;
  size: number;
  entryPrice: number;
  /** Exchange mark price at fetch time (backend `lastPrice`); undefined if not provided */
  markPrice?: number;
  pnl: number;
  leverage: number;
  liquidationPrice?: number;
  breakEvenPrice?: number;
  margin?: number;
  marginType?: string;
}

interface Order {
  id: string;
  symbol: string;
  price: number;
  stopPrice?: number;
  orderType: string;
  transactionType: string;
  quantity: number;
  status: string;
  filledQuantity?: number;
  timestamp?: string | number;
  orderCategory?: 'basic' | 'conditional';
  closePosition?: boolean;
}

interface AccountDetails {
  equity: number;
  availableBalance: number;
  totalMargin?: number;
}

interface SymbolInfo {
  verified?: boolean;
  tickSize: string;
  stepSize: string;
  minQty: number;
  minNotional: number;
  maxLeverage: number;
}

interface RefreshOptions {
  force?: boolean;
}

interface TradingDataContextType {
  // Data
  positions: Position[];
  orders: Order[];
  accountDetails: AccountDetails | null;
  symbolInfo: SymbolInfo;
  existingPosition: Position | null;
  
  // Verified source scope; local-storage hydration never grants readiness.
  dataScope: { accountId: string; symbol: string; asOf: number } | null;
  // Loading states
  loading: boolean;
  error: string | null;
  lastRefresh: number | null;
  
  // Actions
  /**
   * Refresh positions/orders/account/symbol info for the selected account + active symbol.
   * Pass `{ force: true }` after a mutation (place/close/cancel/SL-TP) to bypass the client and
   * server caches and the throttle, so the UI reflects the change instead of a cached snapshot.
   */
  refreshAll: (options?: RefreshOptions) => Promise<void>;
  setActiveSymbol: (symbol: string) => void;
  activeSymbol: string;
}

const TradingDataContext = createContext<TradingDataContextType | undefined>(undefined);

// ============================================================================
// Hook
// ============================================================================

export const useTradingData = () => {
  const context = useContext(TradingDataContext);
  if (context === undefined) {
    throw new Error('useTradingData must be used within a TradingDataProvider');
  }
  return context;
};

// ============================================================================
// Provider
// ============================================================================

interface TradingDataProviderProps {
  children: ReactNode;
}

// Global promise cache to deduplicate simultaneous fetches
const DATA_PROMISE_CACHE = new Map<string, Promise<unknown>>();

// Stale-while-revalidate cache for account details (longer TTL)
interface CachedData<T> {
  data: T;
  timestamp: number;
}
const ACCOUNT_DETAILS_CACHE = new Map<string, CachedData<AccountDetails>>();
const ACCOUNT_CACHE_TTL = 30000; // 30 seconds - account balance doesn't change every second
const ACCOUNT_CACHE_STALE_TTL = 60000; // 60 seconds - serve stale data while refreshing

// Cache for aggregated summary data
interface SummaryCache {
  asOf: number;
  positions: Position[];
  orders: Order[];
  accountDetails: AccountDetails | null;
  symbolInfo: SymbolInfo;
  timestamp: number;
}
const SUMMARY_CACHE = new Map<string, SummaryCache>();
const SUMMARY_CACHE_TTL = 5000; // 5 seconds for summary data

/** Broker order status → upper snake case ("trigger pending" → "TRIGGER_PENDING"). */
function normalizeOrderStatus(status: unknown): string {
  return String(status ?? '').trim().toUpperCase().replace(/\s+/g, '_');
}
const TERMINAL_ORDER_STATUSES = new Set([
  'COMPLETE', 'FILLED', 'REJECTED', 'CANCELLED', 'CANCELED', 'EXPIRED',
]);

const DEFAULT_SYMBOL_INFO: SymbolInfo = {
  tickSize: '0.01',
  stepSize: '0.001',
  minQty: 0,
  minNotional: 0,
  maxLeverage: 125,
};

// ============================================================================
// Local Storage Cache
// ============================================================================

const localCache = {
  get: <T,>(key: string): T | null => {
    try {
      if (typeof window === 'undefined') return null;
      const item = window.localStorage.getItem(key);
      if (!item) return null;
      
      const parsed = JSON.parse(item);
      if (!parsed || !parsed.timestamp) return null;
      
      // Check TTL if specified in the stored object (optional)
      if (parsed.expiry && Date.now() > parsed.expiry) {
        window.localStorage.removeItem(key);
        return null;
      }
      
      return parsed.data as T;
    } catch (e) {
      console.warn('Failed to read from local storage:', e);
      return null;
    }
  },
  
  set: <T,>(key: string, data: T, ttlMs?: number) => {
    try {
      if (typeof window === 'undefined') return;
      const payload: { data: T; timestamp: number; expiry?: number } = {
        data,
        timestamp: Date.now(),
      };
      
      if (ttlMs) {
        payload.expiry = Date.now() + ttlMs;
      }
      
      window.localStorage.setItem(key, JSON.stringify(payload));
    } catch (e) {
      console.warn('Failed to write to local storage:', e);
    }
  }
};

export const TradingDataProvider: React.FC<TradingDataProviderProps> = ({ children }) => {
  const { selectedAccount } = useAccount();
  const { isLoggedIn, isLoading: authLoading } = useAuth();
  
  // Active symbol for position/order filtering
  const [activeSymbol, setActiveSymbol] = useState<string>('');
  
  // Core data
  const [positions, setPositions] = useState<Position[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [accountDetails, setAccountDetails] = useState<AccountDetails | null>(null);
  const [symbolInfo, setSymbolInfo] = useState<SymbolInfo>(DEFAULT_SYMBOL_INFO);
  
  // Loading states
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<number | null>(null);
  const [dataScope, setDataScope] = useState<TradingDataContextType['dataScope']>(null);
  const scopeKey = `${selectedAccount?._id}:${activeSymbol}:${isLoggedIn}:${authLoading}`;
  const currentScope = useRef(scopeKey);
  useLayoutEffect(() => {
    currentScope.current = scopeKey;
    return () => { currentScope.current = ""; };
  }, [scopeKey]);
  
  // Refs for deduplication
  const fetchInProgress = useRef<string | null>(null);
  const lastFetchTime = useRef({ key: '', at: 0 });
  // Sequence number of the latest refresh. Within one scope a newer (e.g. forced, post-mutation)
  // request must win over an older in-flight one.
  const requestSeqRef = useRef(0);
  // Which account the positions/orders/accountDetails state currently belongs to
  const dataAccountIdRef = useRef<string | null>(null);
  const MIN_FETCH_INTERVAL = 1000; // 1 second between fetches
  
  // Derived: existing position for active symbol
  const existingPosition = useMemo(
    () => positions.find(p => p.symbol === activeSymbol) || null,
    [positions, activeSymbol]
  );
  
  // ============================================================================
  // Fetch Functions
  // ============================================================================
  
  const fetchPositions = useCallback(async (account: TradingAccount, force = false): Promise<Position[]> => {
    const cacheKey = `positions-${account._id}`;
    
    let promise = DATA_PROMISE_CACHE.get(cacheKey) as Promise<Position[]> | undefined;
    if (promise && !force) return promise;
    
    promise = (async () => {
      try {
        const response = await api.get('/positions', {
          params: {
            vendor: account.accountType,
            accountId: account._id,
          },
        });
        
        if (response.data?.success) {
          const posData = response.data.data || response.data.positions || [];
          return posData
            .filter((p: { quantity: number }) => Math.abs(p.quantity) > 0)
            .map((p: {
              id?: string;
              symbol: string;
              quantity: number;
              entryPrice?: number;
              averagePrice?: number;
              pnl?: number;
              unrealizedPnl?: number;
              leverage?: number;
              liquidationPrice?: number;
              breakEvenPrice?: number;
              margin?: number;
              marginType?: string;
            }) => ({
              id: p.id || p.symbol,
              symbol: p.symbol,
              size: toSafeNumber(p.quantity, 0),
              entryPrice: toSafeNumber(p.entryPrice || p.averagePrice, 0),
              pnl: toSafeNumber(p.pnl || p.unrealizedPnl, 0),
              leverage: toSafeNumber(p.leverage, 1),
              liquidationPrice: toSafeNumber(p.liquidationPrice),
              breakEvenPrice: toSafeNumber(p.breakEvenPrice),
              margin: p.margin,
              marginType: p.marginType,
            }));
        }
        return [];
      } finally {
        setTimeout(() => DATA_PROMISE_CACHE.delete(cacheKey), 2000);
      }
    })();
    
    DATA_PROMISE_CACHE.set(cacheKey, promise);
    return promise;
  }, []);
  
  const fetchOrders = useCallback(async (account: TradingAccount, force = false): Promise<Order[]> => {
    const cacheKey = `orders-${account._id}`;
    
    let promise = DATA_PROMISE_CACHE.get(cacheKey) as Promise<Order[]> | undefined;
    if (promise && !force) return promise;
    
    promise = (async () => {
      try {
        const response = await api.get('/orders', {
          params: {
            vendor: account.accountType,
            accountId: account._id,
          },
        });
        
        if (response.data?.success) {
          const ordersData = response.data.orders || response.data.data || [];
          return ordersData
            // Only working orders: Upstox returns the whole day's book, including completed,
            // rejected and cancelled orders (TA-061)
            .filter((o: { status?: string }) => !TERMINAL_ORDER_STATUSES.has(normalizeOrderStatus(o.status)))
            .map((o: {
            id?: string;
            orderId?: string;
            symbol: string;
            price?: string | number;
            stopPrice?: string | number;
            orderType?: string;
            type?: string;
            transactionType?: string;
            side?: string;
            quantity?: string | number;
            origQty?: string | number;
            status: string;
            filledQuantity?: string | number;
            executedQty?: string | number;
            timestamp?: string | number;
            time?: string | number;
            orderCategory?: 'basic' | 'conditional';
            closePosition?: boolean;
            // Upstox field names (raw order book)
            order_id?: string;
            trading_symbol?: string;
            tradingsymbol?: string;
            transaction_type?: string;
            order_type?: string;
            trigger_price?: string | number;
            filled_quantity?: string | number;
            order_timestamp?: string;
          }) => ({
            // Upstox orders used to map to id '' (so cancel hit DELETE /orders/) and empty
            // side/type (TA-061)
            id: String(o.id || o.orderId || o.order_id || ''),
            symbol: o.symbol || o.trading_symbol || o.tradingsymbol || '',
            price: parseFloat(String(o.price)) || 0,
            stopPrice: parseFloat(String(o.stopPrice ?? o.trigger_price)) || 0,
            orderType: o.orderType || o.type || o.order_type || '',
            transactionType: o.transactionType || o.side || o.transaction_type || '',
            quantity: parseFloat(String(o.quantity || o.origQty)) || 0,
            status: normalizeOrderStatus(o.status),
            filledQuantity: parseFloat(String(o.filledQuantity || o.executedQty || o.filled_quantity)) || 0,
            timestamp: o.timestamp || o.time || o.order_timestamp,
            orderCategory: o.orderCategory,
            closePosition: o.closePosition,
          }));
        }
        return [];
      } finally {
        setTimeout(() => DATA_PROMISE_CACHE.delete(cacheKey), 2000);
      }
    })();
    
    DATA_PROMISE_CACHE.set(cacheKey, promise);
    return promise;
  }, []);
  
  const fetchAccountDetails = useCallback(async (account: TradingAccount, symbol: string, force = false): Promise<{
    accountDetails: AccountDetails | null;
    symbolInfo: SymbolInfo;
    position: Position | null;
  }> => {
    if (account.accountType !== 'binance') {
      // For non-Binance, fetch funds endpoint with longer cache
      const accountCacheKey = `funds-${account._id}`;
      const now = Date.now();

      // Check stale-while-revalidate cache first (skipped on forced refresh)
      const cached = force ? undefined : ACCOUNT_DETAILS_CACHE.get(accountCacheKey);
      if (cached && (now - cached.timestamp) < ACCOUNT_CACHE_TTL) {
        // Fresh cache - return immediately
        return {
          accountDetails: cached.data,
          symbolInfo: DEFAULT_SYMBOL_INFO,
          position: null,
        };
      }

      // Check if we have stale data to return while refreshing
      const hasStaleData = cached && (now - cached.timestamp) < ACCOUNT_CACHE_STALE_TTL;

      let promise = DATA_PROMISE_CACHE.get(accountCacheKey) as Promise<{ accountDetails: AccountDetails | null; symbolInfo: SymbolInfo; position: Position | null }> | undefined;
      if (promise && !force) {
        // Already fetching - return stale data if available, otherwise wait
        if (hasStaleData) {
          return { accountDetails: cached.data, symbolInfo: DEFAULT_SYMBOL_INFO, position: null };
        }
        return promise;
      }

      promise = (async () => {
        try {
          const response = await api.get(`/funds?accountId=${account._id}`);
          const data = response.data;

          // /funds returns { funds: { availableBalance, totalBalance } } (formatFunds). Reading
          // data.available / data.data.* always produced 0 for Upstox (TA-062).
          const funds = data?.funds;
          const availableBalance = parseFloat(funds?.availableBalance ?? data?.available ?? '') || 0;
          const equity = parseFloat(funds?.totalBalance ?? '') || availableBalance;

          const accountDetails = { equity, availableBalance };
          // Cache account details with longer TTL
          ACCOUNT_DETAILS_CACHE.set(accountCacheKey, { data: accountDetails, timestamp: Date.now() });

          return {
            accountDetails,
            symbolInfo: DEFAULT_SYMBOL_INFO,
            position: null,
          };
        } finally {
          setTimeout(() => DATA_PROMISE_CACHE.delete(accountCacheKey), 2000);
        }
      })();

      DATA_PROMISE_CACHE.set(accountCacheKey, promise);

      // Return stale data immediately while refresh happens in background
      if (hasStaleData) {
        promise.catch(() => {}); // Suppress unhandled rejection
        return { accountDetails: cached.data, symbolInfo: DEFAULT_SYMBOL_INFO, position: null };
      }
      return promise;
    }

    // Binance: Check account cache first (account details don't change with symbol)
    const accountCacheKey = `binance-account-${account._id}`;
    const now = Date.now();
    const cachedAccount = ACCOUNT_DETAILS_CACHE.get(accountCacheKey);
    const hasValidAccountCache = cachedAccount && (now - cachedAccount.timestamp) < ACCOUNT_CACHE_TTL;
    const hasStaleAccountCache = cachedAccount && (now - cachedAccount.timestamp) < ACCOUNT_CACHE_STALE_TTL;

    // Symbol-specific cache (shorter TTL since position/leverage can change)
    const symbolCacheKey = `binance-details-${account._id}-${symbol}`;
    let promise = DATA_PROMISE_CACHE.get(symbolCacheKey) as Promise<{ accountDetails: AccountDetails | null; symbolInfo: SymbolInfo; position: Position | null }> | undefined;

    // If we have fresh account cache and are already fetching, return cached account data
    if (promise && hasValidAccountCache) {
      // Return immediately with cached account, let symbol fetch complete in background
      return promise;
    }

    if (promise) return promise;

    promise = (async () => {
      try {
        const response = await api.get('/binance/position-details', {
          params: {
            accountId: account._id,
            symbol,
          },
        });

        const data = response.data;
        if (!data?.success) {
          // Return cached account data if available
          if (hasStaleAccountCache) {
            return { accountDetails: cachedAccount.data, symbolInfo: DEFAULT_SYMBOL_INFO, position: null };
          }
          return { accountDetails: null, symbolInfo: DEFAULT_SYMBOL_INFO, position: null };
        }

        const acctData = data.account;
        const symInfo = data.symbolInfo;
        const posData = data.position;

        const accountDetails = acctData ? {
          equity: acctData.equity || 0,
          availableBalance: acctData.availableBalance ?? Number.NaN,
          totalMargin: acctData.totalMargin,
        } : null;

        // Cache account details separately with longer TTL
        if (accountDetails) {
          ACCOUNT_DETAILS_CACHE.set(accountCacheKey, { data: accountDetails, timestamp: Date.now() });
        }

        return {
          accountDetails,
          symbolInfo: symInfo ? {
            tickSize: symInfo.tickSize || DEFAULT_SYMBOL_INFO.tickSize,
            stepSize: symInfo.stepSize || DEFAULT_SYMBOL_INFO.stepSize,
            minQty: symInfo.minQty || DEFAULT_SYMBOL_INFO.minQty,
            minNotional: symInfo.minNotional || DEFAULT_SYMBOL_INFO.minNotional,
            maxLeverage: symInfo.maxLeverage || posData?.maxLeverage || DEFAULT_SYMBOL_INFO.maxLeverage,
          } : DEFAULT_SYMBOL_INFO,
          position: posData && toSafeNumber(posData.size, 0) !== 0 ? {
            id: posData.symbol,
            symbol: posData.symbol,
            size: toSafeNumber(posData.size, 0),
            entryPrice: toSafeNumber(posData.entryPrice, 0),
            pnl: toSafeNumber(posData.pnl, 0),
            leverage: toSafeNumber(posData.leverage, 1),
            liquidationPrice: toSafeNumber(posData.liquidationPrice),
            breakEvenPrice: toSafeNumber(posData.breakEvenPrice),
            margin: toSafeNumber(posData.margin, 0),
            marginType: posData.marginType,
          } : null,
        };
      } finally {
        // Symbol-specific cache expires faster
        setTimeout(() => DATA_PROMISE_CACHE.delete(symbolCacheKey), 5000);
      }
    })();

    DATA_PROMISE_CACHE.set(symbolCacheKey, promise);

    // Stale-while-revalidate: Return cached account data immediately while refresh happens
    if (hasStaleAccountCache) {
      // Let the fetch complete in background, return stale account data now
      promise.then(() => {}).catch(() => {}); // Suppress unhandled rejection
      return {
        accountDetails: cachedAccount.data,
        symbolInfo: DEFAULT_SYMBOL_INFO, // Will be updated when promise resolves
        position: null,
      };
    }

    return promise;
  }, []);

  // Fetch all trading data in a single aggregated call (for Binance)
  const fetchTradingSummary = useCallback(async (
    account: TradingAccount,
    symbol: string,
    force = false
  ): Promise<{
    asOf: number;
    positions: Position[];
    orders: Order[];
    accountDetails: AccountDetails | null;
    symbolInfo: SymbolInfo;
  }> => {
    const cacheKey = `summary-${account._id}-${symbol}`;
    const now = Date.now();

    // Check cache first
    // A forced refresh after a mutation must not be served a snapshot
    const cached = force ? undefined : SUMMARY_CACHE.get(cacheKey);
    if (cached && (now - cached.timestamp) < SUMMARY_CACHE_TTL) {
      return {
        asOf: cached.asOf,
        positions: cached.positions,
        orders: cached.orders,
        accountDetails: cached.accountDetails,
        symbolInfo: cached.symbolInfo,
      };
    }

    // Check if already fetching
    let promise = DATA_PROMISE_CACHE.get(cacheKey) as Promise<{
      asOf: number;
      positions: Position[];
      orders: Order[];
      accountDetails: AccountDetails | null;
      symbolInfo: SymbolInfo;
    }> | undefined;

    if (promise && !force) {
      // Return cached data while waiting if available
      if (cached) {
        return {
          asOf: cached.asOf,
          positions: cached.positions,
          orders: cached.orders,
          accountDetails: cached.accountDetails,
          symbolInfo: cached.symbolInfo,
        };
      }
      return promise;
    }

    promise = (async () => {
      try {
        const response = await api.get('/trading/summary', {
          params: {
            accountId: account._id,
            symbol,
            // Ask the server to skip its short-lived response cache
            ...(force ? { fresh: 1 } : {}),
          },
        });

        const data = response.data;
        if (!data?.success) {
          // Surface the failure instead of returning empty lists, which the UI would
          // render as "no positions / no orders" (TA-030).
          throw new Error(data?.error || 'Failed to load trading summary');
        }

        // Transform positions
        const positions: Position[] = (data.positions || []).map((p: {
          id?: string;
          symbol: string;
          quantity: number;
          averagePrice?: number;
          lastPrice?: number;
          pnl?: number;
          leverage?: number;
          liquidationPrice?: number;
          breakEvenPrice?: number;
          margin?: number;
          marginType?: string;
        }) => ({
          id: p.id || p.symbol,
          symbol: p.symbol,
          size: toSafeNumber(p.quantity, 0),
          entryPrice: toSafeNumber(p.averagePrice, 0),
          markPrice: toSafeNumber(p.lastPrice),
          pnl: toSafeNumber(p.pnl, 0),
          leverage: toSafeNumber(p.leverage, 1),
          liquidationPrice: toSafeNumber(p.liquidationPrice),
          breakEvenPrice: toSafeNumber(p.breakEvenPrice),
          margin: toSafeNumber(p.margin, 0),
          marginType: p.marginType,
        }));

        // Transform orders
        const orders: Order[] = (data.orders || []).map((o: {
          id?: string;
          orderId?: string;
          symbol: string;
          price?: string | number;
          stopPrice?: string | number;
          type?: string;
          side?: string;
          origQty?: string | number;
          status: string;
          executedQty?: string | number;
          time?: string | number;
          orderCategory?: 'basic' | 'conditional';
          closePosition?: boolean;
        }) => ({
          id: o.id || String(o.orderId) || '',
          symbol: o.symbol,
          price: parseFloat(String(o.price)) || 0,
          stopPrice: parseFloat(String(o.stopPrice)) || 0,
          orderType: o.type || '',
          transactionType: o.side || '',
          quantity: parseFloat(String(o.origQty)) || 0,
          status: o.status,
          filledQuantity: parseFloat(String(o.executedQty)) || 0,
          timestamp: o.time,
          orderCategory: o.orderCategory,
          closePosition: o.closePosition,
        }));

        // Transform account details
        const accountDetails: AccountDetails | null = data.accountDetails ? {
          equity: data.accountDetails.equity || 0,
          availableBalance: data.accountDetails.availableBalance ?? Number.NaN,
          totalMargin: data.accountDetails.totalMargin,
        } : null;

        // Transform symbol info
        const symbolInfo: SymbolInfo = data.symbolInfo ? {
          verified: data.symbolInfo.verified === true,
          tickSize: String(data.symbolInfo.tickSize ?? ""),
          stepSize: String(data.symbolInfo.stepSize ?? ""),
          minQty: data.symbolInfo.minQty,
          minNotional: data.symbolInfo.minNotional,
          maxLeverage: data.symbolInfo.maxLeverage,
        } : DEFAULT_SYMBOL_INFO;

        const asOf = typeof data.asOf === 'number' ? data.asOf : 0;
        // Cache the result
        SUMMARY_CACHE.set(cacheKey, {
          asOf,
          positions,
          orders,
          accountDetails,
          symbolInfo,
          timestamp: Date.now(),
        });

        // Also update account details cache
        if (accountDetails) {
          ACCOUNT_DETAILS_CACHE.set(`binance-account-${account._id}`, {
            data: accountDetails,
            timestamp: Date.now(),
          });
        }

        return { positions, orders, accountDetails, symbolInfo, asOf };
      } catch (err) {
        // Don't let a failed request be re-served to callers for the next few seconds
        if (DATA_PROMISE_CACHE.get(cacheKey) === promise) DATA_PROMISE_CACHE.delete(cacheKey);
        throw err;
      } finally {
        setTimeout(() => {
          if (DATA_PROMISE_CACHE.get(cacheKey) === promise) DATA_PROMISE_CACHE.delete(cacheKey);
        }, SUMMARY_CACHE_TTL);
      }
    })();

    DATA_PROMISE_CACHE.set(cacheKey, promise);
    return promise;
  }, []);



  // ============================================================================
  // Local Storage Persistence
  // ============================================================================

  // On account change: replace (never merge) account-scoped data with that account's cached
  // positions/orders, or empty lists. Keeping the previous account's data when the new one
  // had no cache showed (and let the panel close) A's positions under B (TA-003).
  // Funds and rules must come from the scoped summary, never local storage.
  const selectedAccountId = selectedAccount?._id ?? null;
  useEffect(() => {
    dataAccountIdRef.current = selectedAccountId;
    setLastRefresh(null);
    setError(null);
    setAccountDetails(null);
    if (!selectedAccountId) return;

    const cachedData = localCache.get<{
      positions: Position[];
      orders: Order[];
    }>(`spikeyCoins_tradingData_${selectedAccountId}`);
    setPositions(cachedData?.positions || []);
    setOrders(cachedData?.orders || []);
  }, [selectedAccountId]);

  // Save to local storage whenever data changes
  useEffect(() => {
    if (!selectedAccountId) return;
    // Only persist data that belongs to the selected account
    if (dataAccountIdRef.current !== selectedAccountId) return;

    const cacheKey = `spikeyCoins_tradingData_${selectedAccountId}`;

    // Debounce save slightly to avoid thrashing
    const timeoutId = setTimeout(() => {
      localCache.set(cacheKey, {
        positions,
        orders,
        accountDetails, // accountDetails is global for the account
        // We don't save symbolInfo here as it's specific to activeSymbol, saved separately below
      }, 5 * 60 * 1000); // 5 minute TTL for trading data
    }, 500);

    return () => clearTimeout(timeoutId);
  }, [positions, orders, accountDetails, selectedAccountId]);

  // Save symbol info separately
  useEffect(() => {
    if (activeSymbol && symbolInfo && symbolInfo.tickSize !== DEFAULT_SYMBOL_INFO.tickSize) {
      const symbolCacheKey = `spikeyCoins_symbolInfo_${activeSymbol}`;
      localCache.set(symbolCacheKey, symbolInfo, 24 * 60 * 60 * 1000); // 24h TTL for symbol info
    }
  }, [activeSymbol, symbolInfo]);

  // ============================================================================
  // Background Sync
  // ============================================================================

  const prefetchSymbolInfo = useCallback(async () => {
    // Check if we've already prefetched recently (24h cache for this check)
    if (localCache.get('spikeyCoins_lastSymbolInfoPrefetch')) {
      return;
    }

    try {
      const response = await api.get('/binance/exchange-info');
      if (response.data.success && response.data.data.symbols) {
        const symbols = response.data.data.symbols;
        let count = 0;
        
        symbols.forEach((s: any) => {
          const priceFilter = s.filters?.find((f: any) => f.filterType === 'PRICE_FILTER');
          const lotSizeFilter = s.filters?.find((f: any) => f.filterType === 'LOT_SIZE');
          const minNotionalFilter = s.filters?.find((f: any) => f.filterType === 'MIN_NOTIONAL');
          
          const info: SymbolInfo = {
            tickSize: priceFilter?.tickSize || '0.01',
            stepSize: lotSizeFilter?.stepSize || '0.001',
            minQty: lotSizeFilter?.minQty ? parseFloat(lotSizeFilter.minQty) : 0,
            minNotional: minNotionalFilter ? parseFloat(minNotionalFilter.notional || '5') : 5,
            maxLeverage: 20 // Default safe value
          };
          
          // Cache individual symbol info
          localCache.set(`spikeyCoins_symbolInfo_${s.symbol}`, info, 24 * 60 * 60 * 1000);
          count++;
        });
        
        // Mark prefetch as done
        localCache.set('spikeyCoins_lastSymbolInfoPrefetch', { timestamp: Date.now() }, 24 * 60 * 60 * 1000);
        console.log(`[TradingDataContext] Pre-warmed cache for ${count} symbols`);
      }
    } catch (e) {
      console.warn('Failed to prefetch symbol info', e);
    }
  }, []);

  // Run prefetch on mount
  useEffect(() => {
    prefetchSymbolInfo();
  }, [prefetchSymbolInfo]);

  // ============================================================================
  // Main Refresh
  // ============================================================================

  const refreshAll = useCallback(async (options: RefreshOptions = {}) => {
    const { force = false } = options;
    const requestScope = scopeKey;
    if (currentScope.current !== requestScope) return;
    if (!selectedAccount) {
      setDataScope(null);
      setPositions([]);
      setOrders([]);
      setAccountDetails(null);
      setSymbolInfo(DEFAULT_SYMBOL_INFO);
      return;
    }

    // Do not fetch private account trading data while auth is settling or if user is not signed in
    if (authLoading || !isLoggedIn) {
      setDataScope(null);
      setPositions([]);
      setOrders([]);
      setAccountDetails(null);
      setSymbolInfo(DEFAULT_SYMBOL_INFO);
      return;
    }

    // Prevent duplicate fetches
    const now = Date.now();
    // A forced refresh (after a mutation) skips the dedupe/throttle: an in-flight request may
    // predate the change (TA-025).
    if (!force) {
      if (fetchInProgress.current === requestScope) return;
      if (lastFetchTime.current.key === requestScope && now - lastFetchTime.current.at < MIN_FETCH_INTERVAL) return;
    }

    const seq = ++requestSeqRef.current;
    const isLatest = () => currentScope.current === requestScope && requestSeqRef.current === seq;
    fetchInProgress.current = requestScope;
    lastFetchTime.current = { key: requestScope, at: now };
    setLoading(true);
    setError(null);

    try {
      // Use aggregated endpoint for Binance accounts (single API call instead of 3)
      if (selectedAccount.accountType === 'binance' && activeSymbol) {
        const summaryData = await fetchTradingSummary(selectedAccount, activeSymbol, force);
        if (!isLatest()) return;
        dataAccountIdRef.current = selectedAccount._id;
        setDataScope({ accountId: selectedAccount._id, symbol: activeSymbol, asOf: summaryData.asOf });

        setPositions(summaryData.positions);
        setOrders(summaryData.orders);
        setAccountDetails(summaryData.accountDetails);
        setSymbolInfo(summaryData.symbolInfo);
      } else {
        // Fallback to separate calls for non-Binance accounts or when no symbol
        const [positionsData, ordersData, detailsData] = await Promise.all([
          fetchPositions(selectedAccount, force),
          fetchOrders(selectedAccount, force),
          activeSymbol ? fetchAccountDetails(selectedAccount, activeSymbol, force) : Promise.resolve({ accountDetails: null, symbolInfo: DEFAULT_SYMBOL_INFO, position: null }),
        ]);

        if (!isLatest()) return;
        dataAccountIdRef.current = selectedAccount._id;
        // Fallback endpoints do not supply verified symbol rules/source freshness.
        setDataScope(null);
        setAccountDetails(detailsData.accountDetails);
        setPositions(positionsData);
        setOrders(ordersData);

        if (detailsData.accountDetails) {
          setAccountDetails(detailsData.accountDetails);
        }
        if (detailsData.symbolInfo) {
          setSymbolInfo(detailsData.symbolInfo);
        }
      }

      setLastRefresh(Date.now());
    } catch (err) {
      if (!isLatest()) return;
      setDataScope(null);
      const errorMessage = err instanceof Error ? err.message : 'Failed to fetch trading data';
      setError(errorMessage);
      console.error('TradingDataContext refresh error:', err);
    } finally {
      if (requestSeqRef.current === seq && fetchInProgress.current === requestScope) {
        fetchInProgress.current = null;
      }
      if (isLatest()) setLoading(false);
    }
  }, [scopeKey, selectedAccount, activeSymbol, isLoggedIn, authLoading, fetchPositions, fetchOrders, fetchAccountDetails, fetchTradingSummary]);
  
  // ============================================================================
  // Effects
  // ============================================================================
  
  // Refresh when account or symbol changes
  useEffect(() => {
    if (selectedAccount) {
      refreshAll();
    }
  }, [selectedAccount?._id, activeSymbol, isLoggedIn, authLoading]); // eslint-disable-line react-hooks/exhaustive-deps
  
  // ============================================================================
  // Context Value
  // ============================================================================
  
  const visibleScope =
    dataScope?.accountId === selectedAccount?._id && dataScope?.symbol === activeSymbol && isLoggedIn && !authLoading
      ? dataScope
      : null;
  const value = useMemo<TradingDataContextType>(() => ({
    positions,
    orders,
    accountDetails,
    symbolInfo,
    existingPosition,
    loading,
    error,
    lastRefresh,
    dataScope: visibleScope,
    refreshAll,
    setActiveSymbol,
    activeSymbol,
  }), [positions, orders, accountDetails, symbolInfo, existingPosition, loading, error, lastRefresh, visibleScope, refreshAll, activeSymbol]);
  
  return (
    <TradingDataContext.Provider value={value}>
      {children}
    </TradingDataContext.Provider>
  );
};

export type { Position, Order, AccountDetails, SymbolInfo };
