import { Router, Response } from "express";
import { requireAuth, requireAccountAccess, AuthenticatedRequest } from "../lib/auth-middleware";
import { asyncHandler } from "../lib/async-handler";
import { BrokerFactory } from "../lib/broker-factory";
import { formatPosition, toNumber } from "../lib/format-utils";
import { UpstoxPosition, UpstoxOrder, UpstoxFunds } from "../lib/upstox-types";

const router: Router = Router();

// ============================================================================
// In-Memory Response Cache (deduplicates rapid requests from multiple tabs)
// ============================================================================
interface CachedResponse {
  promise: Promise<unknown>;
  timestamp: number;
}
const SUMMARY_RESPONSE_CACHE = new Map<string, CachedResponse>();
const SUMMARY_CACHE_TTL = 10_000; // 10 seconds

function getCachedSummary(key: string): Promise<unknown> | null {
  const cached = SUMMARY_RESPONSE_CACHE.get(key);
  if (cached && Date.now() - cached.timestamp < SUMMARY_CACHE_TTL) {
    return cached.promise;
  }
  SUMMARY_RESPONSE_CACHE.delete(key);
  return null;
}

function setCachedSummary(key: string, promise: Promise<unknown>): void {
  SUMMARY_RESPONSE_CACHE.set(key, { promise, timestamp: Date.now() });
  if (SUMMARY_RESPONSE_CACHE.size > 100) {
    const now = Date.now();
    for (const [k, v] of SUMMARY_RESPONSE_CACHE) {
      if (now - v.timestamp > SUMMARY_CACHE_TTL) {
        SUMMARY_RESPONSE_CACHE.delete(k);
      }
    }
  }
}

// GET /api/trading/summary - Aggregated endpoint for all trading data
router.get(
  "/summary",
  requireAuth,
  requireAccountAccess,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { symbol, fresh } = req.query;
    const account = req.account!;
    // `fresh=1` is sent by the client right after a mutation (order/close/cancel/SL-TP) so it
    // sees the new state instead of a snapshot from up to 10s ago (TA-025).
    const bypassCache = fresh === "1" || fresh === "true";

    // Check in-memory cache first. It still dedupes rapid requests across tabs, but responses
    // are never stored by the browser: a browser-cached copy would also defeat `fresh`.
    const cacheKey = `summary-${account._id}-${symbol || ""}`;
    const cached = bypassCache ? null : getCachedSummary(cacheKey);
    if (cached) {
      res.set({
        "Cache-Control": "private, no-store",
        "X-Cache": "HIT",
      });
      return res.json(await cached);
    }

    const fetchPromise = (async () => {
      const response: {
        success: boolean;
        positions: any[];
        orders: any[];
        accountDetails: any | null;
        symbolInfo: any | null;
        accountType: string;
        asOf: number;
      } = {
        success: true,
        positions: [],
        orders: [],
        accountDetails: null,
        symbolInfo: null,
        accountType: account.accountType,
        asOf: Date.now(),
      };

      if (account.accountType === "binance") {
        const tradingSegment = account.metadata?.tradingSegment || "spot";

        const binanceService = BrokerFactory.getBinanceClient(account);

        if (tradingSegment === "usdm") {
          const [
            accountInfo,
            positions,
            basicOrders,
            algoOrders,
            exchangeInfo,
            leverageBrackets,
          ] = await Promise.all([
            binanceService.getFuturesAccount(),
            binanceService.getFuturesPositions(),
            binanceService.getFuturesOpenOrders(),
            binanceService.getFuturesOpenAlgoOrders(),
            symbol ? binanceService.getFuturesExchangeInfo() : Promise.resolve(null),
            symbol ? binanceService.getFuturesLeverageBrackets(symbol as string) : Promise.resolve(null),
          ]);

          const totalMaintMargin = parseFloat(accountInfo.totalMaintMargin);
          const totalMarginBalance = parseFloat(accountInfo.totalMarginBalance);
          const availableBalance = parseFloat(accountInfo.availableBalance);
          const totalUnrealizedProfit = parseFloat(accountInfo.totalUnrealizedProfit);

          response.accountDetails = {
            equity: totalMarginBalance,
            availableBalance,
            totalMargin: totalMaintMargin,
            unrealizedPnl: totalUnrealizedProfit,
          };

          response.positions = (positions || [])
            .filter((p: any) => Math.abs(toNumber(p.positionAmt)) > 0)
            .map((p: any) => formatPosition(account, p, { tradingSegment }));

          const normalizedBasic = (basicOrders || []).map((o: any) => ({
            ...o,
            id: o.orderId?.toString(),
            orderCategory: "basic",
            accountId: account._id,
            vendor: account.accountType,
          }));

          const normalizedAlgo = (algoOrders || []).map((o: any) => ({
            id: o.algoId?.toString(),
            orderId: o.algoId,
            clientOrderId: o.clientAlgoId,
            symbol: o.symbol,
            side: o.side,
            type: o.orderType,
            origQty: o.quantity,
            price: o.price || "0",
            stopPrice: o.triggerPrice || o.stopPrice,
            status: o.algoStatus,
            time: o.createTime,
            updateTime: o.updateTime,
            orderCategory: "conditional",
            // Keep whole-position / reduce-only flags so the UI counts these stops as coverage
            // and doesn't offer the full quantity for a duplicate SL/TP (TA-036)
            closePosition: o.closePosition === true || o.closePosition === "true",
            reduceOnly: o.reduceOnly === true || o.reduceOnly === "true",
            accountId: account._id,
            vendor: account.accountType,
          }));

          response.orders = [...normalizedBasic, ...normalizedAlgo];

          if (symbol && exchangeInfo) {
            const symbolData = exchangeInfo.symbols?.find(
              (s: any) => s.symbol === symbol
            );
            if (symbolData) {
              const priceFilter = symbolData.filters?.find(
                (f: any) => f.filterType === "PRICE_FILTER"
              );
              const lotSizeFilter = symbolData.filters?.find(
                (f: any) => f.filterType === "LOT_SIZE"
              );
              const minNotionalFilter = symbolData.filters?.find(
                (f: any) => f.filterType === "MIN_NOTIONAL"
              );

              const bracket = Array.isArray(leverageBrackets)
                ? leverageBrackets.find((item: { symbol: string }) => item.symbol === symbol)
                : leverageBrackets;
              const maxLeverage = bracket?.brackets?.[0]?.initialLeverage;

              response.symbolInfo = {
                verified: !!priceFilter && !!lotSizeFilter && !!minNotionalFilter,
                tickSize: priceFilter?.tickSize,
                stepSize: lotSizeFilter?.stepSize,
                minQty: parseFloat(lotSizeFilter?.minQty),
                minNotional: parseFloat(minNotionalFilter?.notional ?? minNotionalFilter?.minNotional),
                maxLeverage,
              };
            }
          }
        } else {
          const [accountInfo, spotOrders] = await Promise.all([
            binanceService.getSpotAccount(),
            binanceService.getSpotOpenOrders(),
          ]);

          const usdtBalance = accountInfo.balances?.find(
            (b: any) => b.asset === "USDT"
          );
          response.accountDetails = {
            equity: parseFloat(usdtBalance?.free || "0") + parseFloat(usdtBalance?.locked || "0"),
            availableBalance: parseFloat(usdtBalance?.free || "0"),
          };

          response.orders = (spotOrders || []).map((o: any) => ({
            ...o,
            id: o.orderId?.toString(),
            orderCategory: "basic",
            accountId: account._id,
            vendor: account.accountType,
          }));

          response.positions = [];
        }
      } else if (account.accountType === "upstox") {
        if (!account.accessToken) {
          throw new Error("Account not authenticated");
        }
        const upstoxClient = BrokerFactory.getUpstoxClient(account);

        try {
          const [positions, orders, funds]: [UpstoxPosition[], UpstoxOrder[], UpstoxFunds | null] = await Promise.all([
            upstoxClient.getPositions().catch(() => [] as UpstoxPosition[]),
            upstoxClient.getOrders().catch(() => [] as UpstoxOrder[]),
            upstoxClient.getFunds().catch(() => null as UpstoxFunds | null),
          ]);

          response.positions = (positions || []).map((p: UpstoxPosition) => formatPosition(account, p));

          response.orders = (orders || []).map((o: UpstoxOrder) => ({
            ...o,
            accountId: account._id,
            vendor: account.accountType,
          }));

          if (funds) {
            const available = funds.equity?.available_margin ?? 0;
            const availableVal = typeof available === "number" ? available : parseFloat(available || "0");
            response.accountDetails = {
              equity: availableVal,
              availableBalance: availableVal,
            };
          }
        } catch (upstoxError: unknown) {
          console.warn("Upstox SDK error:", upstoxError instanceof Error ? upstoxError.message : "Unknown error");
        }
      } else {
        throw new Error("Unsupported account type");
      }

      return response;
    })();

    setCachedSummary(cacheKey, fetchPromise);

    try {
      const result = await fetchPromise;
      res.set({
        "Cache-Control": "private, no-store",
      });
      return res.json(result);
    } catch (error: unknown) {
      SUMMARY_RESPONSE_CACHE.delete(cacheKey);
      throw error;
    }
  })
);

// Deprecated placeholder endpoints (requiring requireAuth to be secure)
router.get(
  "/orders",
  requireAuth,
  asyncHandler(async (req, res) => {
    return res.json({
      success: true,
      orders: [],
      message: "Use /api/trading/summary for aggregated data",
    });
  })
);

router.get(
  "/positions",
  requireAuth,
  asyncHandler(async (req, res) => {
    return res.json({
      success: true,
      positions: [],
      message: "Use /api/trading/summary for aggregated data",
    });
  })
);

router.get(
  "/holdings",
  requireAuth,
  asyncHandler(async (req, res) => {
    return res.json({
      success: true,
      holdings: [],
      message: "Use /api/trading/summary for aggregated data",
    });
  })
);

export default router;
