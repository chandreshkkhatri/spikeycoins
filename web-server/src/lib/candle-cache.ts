import HistoricalDataCache from "../models/historical-data-cache";

/**
 * Shared read/write rules for the MongoDB kline cache (TA-043 / TA-044).
 *
 * Invariants:
 * - Only CLOSED candles are stored (Binance `closeTime` < now), and they are upserted, so a
 *   candle can never be frozen mid-formation. Upserting also repairs rows written before this
 *   rule existed; those lack `closeTime` and are never served.
 * - A cached range is served only if it provably equals what Binance would return: every
 *   candle is closed and trusted, candles are exactly contiguous (`next.open === prev.closeTime
 *   + 1`), and the range edges are covered. The still-open candle is never in the cache, so
 *   any request that reaches it goes to Binance.
 */

export interface CachedCandle {
  timestamp: number; // open time (ms)
  closeTime?: number; // close time (ms); absent on legacy rows
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface CacheRange {
  /** Earliest open time wanted (inclusive). Omitted = "the latest `limit` candles up to endTime". */
  startTime?: number;
  /** Latest open time wanted (inclusive). */
  endTime: number;
  /** Max candles (mirrors the Binance request `limit`). */
  limit: number;
}

/** Interval string → milliseconds (months approximated as 30 days). 0 if unknown. */
export function parseIntervalMs(interval: string): number {
  const match = interval.match(/^(\d+)([mhHdwM])$/);
  if (!match) return 0;
  const val = parseInt(match[1], 10);
  switch (match[2]) {
    case "m": return val * 60 * 1000;
    case "h":
    case "H": return val * 60 * 60 * 1000;
    case "d": return val * 24 * 60 * 60 * 1000;
    case "w": return val * 7 * 24 * 60 * 60 * 1000;
    case "M": return val * 30 * 24 * 60 * 60 * 1000;
    default: return 0;
  }
}

/**
 * Pure coverage check: would Binance return exactly these candles for `range`?
 * `candles` must be sorted ascending by open time.
 */
export function coversRange(
  candles: CachedCandle[],
  range: CacheRange,
  intervalMs: number,
  now: number,
): boolean {
  if (intervalMs <= 0 || candles.length === 0) return false;

  // Every candle closed and written under the closed-only rule
  for (const c of candles) {
    if (typeof c.closeTime !== "number" || c.closeTime >= now) return false;
  }
  // Exactly contiguous: no missing candle anywhere inside the range
  for (let i = 1; i < candles.length; i++) {
    if (candles[i].timestamp !== (candles[i - 1].closeTime as number) + 1) return false;
  }

  const first = candles[0];
  const last = candles[candles.length - 1];
  const full = candles.length >= range.limit;
  // Newest edge: no candle opening at or before endTime may be missing. The next candle
  // opens at last.closeTime + 1, so it must open after endTime, unless Binance would also
  // have stopped at `limit` counting forward from startTime.
  const endCovered = (last.closeTime as number) >= range.endTime;

  if (range.startTime === undefined) {
    // "Latest `limit` up to endTime" → need the newest edge and a full page
    return endCovered && full;
  }
  // Oldest edge: the candle before `first` would open ≈ one interval earlier; it must be
  // before startTime, or it is missing from the cache.
  const startCovered = first.timestamp >= range.startTime && first.timestamp - range.startTime < intervalMs;
  return startCovered && (endCovered || full);
}

/**
 * Return cached candles for the range if the cache fully covers it, otherwise null (caller
 * fetches from Binance). Queries are bounded by `limit`.
 */
export async function readCoveredCandles(
  key: { symbol: string; interval: string; marketType: string },
  range: CacheRange,
  now: number = Date.now(),
): Promise<CachedCandle[] | null> {
  const intervalMs = parseIntervalMs(key.interval);
  if (intervalMs <= 0) return null;

  const base = { symbol: key.symbol, interval: key.interval, marketType: key.marketType };
  let candles: CachedCandle[];
  if (range.startTime !== undefined) {
    candles = await HistoricalDataCache.find({
      ...base,
      timestamp: { $gte: range.startTime, $lte: range.endTime },
    })
      .sort({ timestamp: 1 })
      .limit(range.limit)
      .lean<CachedCandle[]>();
  } else {
    candles = (
      await HistoricalDataCache.find({ ...base, timestamp: { $lte: range.endTime } })
        .sort({ timestamp: -1 })
        .limit(range.limit)
        .lean<CachedCandle[]>()
    ).reverse();
  }

  return coversRange(candles, range, intervalMs, now) ? candles : null;
}

/** Binance kline row: [openTime, open, high, low, close, volume, closeTime, ...]. */
export type BinanceKline = [number, string, string, string, string, string, number, ...unknown[]];

/** Closed klines only, as cache rows. Pure; exported for tests. */
export function closedCandleRows(klines: BinanceKline[], now: number): CachedCandle[] {
  return klines
    .filter((k) => typeof k[6] === "number" && k[6] < now)
    .map((k) => ({
      timestamp: k[0],
      closeTime: k[6],
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]),
    }));
}

/**
 * Upsert the closed candles from a Binance klines response. Upsert (not insert-ignore) so a
 * previously frozen partial candle is overwritten with its final values.
 */
export async function saveClosedKlines(
  key: { symbol: string; interval: string; marketType: string },
  klines: BinanceKline[],
  now: number = Date.now(),
): Promise<void> {
  const rows = closedCandleRows(klines, now);
  if (rows.length === 0) return;
  await HistoricalDataCache.bulkWrite(
    rows.map((row) => ({
      updateOne: {
        filter: { ...key, timestamp: row.timestamp },
        update: { $set: { ...key, ...row } },
        upsert: true,
      },
    })),
    { ordered: false },
  );
}
