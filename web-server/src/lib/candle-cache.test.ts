import { afterEach, describe, expect, it, vi } from "vitest";
import HistoricalDataCache from "../models/historical-data-cache";
import {
  BinanceKline,
  CachedCandle,
  closedCandleRows,
  coversRange,
  saveClosedKlines,
} from "./candle-cache";

const MIN = 60_000;
const T0 = Date.UTC(2026, 10, 1, 0, 0); // a minute boundary

/** n contiguous closed 1m candles starting at `start`. */
function run(start: number, n: number, overrides: Partial<CachedCandle> = {}): CachedCandle[] {
  return Array.from({ length: n }, (_, i) => ({
    timestamp: start + i * MIN,
    closeTime: start + (i + 1) * MIN - 1,
    open: 1, high: 1, low: 1, close: 1, volume: 1,
    ...overrides,
  }));
}

describe("coversRange (TA-043 / TA-044)", () => {
  const now = T0 + 10_000 * MIN;

  it("serves a full, contiguous page of closed candles reaching endTime", () => {
    const candles = run(T0, 1000);
    const endTime = candles[999].timestamp + 30_000; // inside the last candle
    expect(coversRange(candles, { endTime, limit: 1000 }, MIN, now)).toBe(true);
  });

  it("never serves a request that reaches the live candle (it is never cached)", () => {
    const liveNow = T0 + 1000 * MIN + 20_000; // candle #1000 is still open
    const candles = run(T0, 1000); // all closed before liveNow
    expect(coversRange(candles, { endTime: liveNow, limit: 1000 }, MIN, liveNow)).toBe(false);
  });

  it("rejects legacy rows without closeTime (may hold a frozen partial candle)", () => {
    const candles = run(T0, 1000);
    delete candles[999].closeTime;
    expect(coversRange(candles, { endTime: candles[999].timestamp, limit: 1000 }, MIN, now)).toBe(false);
  });

  it("rejects a candle whose closeTime is not in the past", () => {
    const candles = run(T0, 10);
    expect(coversRange(candles, { endTime: candles[9].timestamp, limit: 10 }, MIN, candles[9].closeTime!)).toBe(false);
  });

  it("rejects a page with a missing candle inside it", () => {
    const candles = [...run(T0, 500), ...run(T0 + 501 * MIN, 500)];
    expect(coversRange(candles, { endTime: candles[999].timestamp, limit: 1000 }, MIN, now)).toBe(false);
  });

  it("rejects an older, disconnected block when scrolling back (the stitching bug)", () => {
    // Cache holds day D; the chart asks for history ending three days later.
    const dayD = run(T0, 1000);
    const endTime = T0 + 3 * 24 * 60 * MIN;
    expect(coversRange(dayD, { endTime, limit: 1000 }, MIN, endTime + MIN)).toBe(false);
  });

  it("requires a full page when no startTime is given", () => {
    const candles = run(T0, 999);
    expect(coversRange(candles, { endTime: candles[998].timestamp, limit: 1000 }, MIN, now)).toBe(false);
  });

  it("with startTime: needs the start edge, and either the end edge or a full page", () => {
    const candles = run(T0, 100);
    const range = { startTime: T0 - 10_000, endTime: candles[99].timestamp, limit: 1000 };
    expect(coversRange(candles, range, MIN, now)).toBe(true);
    // first cached candle is more than an interval after startTime → one is missing
    expect(coversRange(candles, { ...range, startTime: T0 - 2 * MIN }, MIN, now)).toBe(false);
    // end not reached, but a full page from startTime is what Binance returns too
    expect(coversRange(candles, { startTime: T0, endTime: T0 + 5000 * MIN, limit: 100 }, MIN, now)).toBe(true);
    expect(coversRange(candles, { startTime: T0, endTime: T0 + 5000 * MIN, limit: 1000 }, MIN, now)).toBe(false);
  });

  it("rejects unknown intervals and empty results", () => {
    expect(coversRange(run(T0, 5), { endTime: T0, limit: 5 }, 0, now)).toBe(false);
    expect(coversRange([], { endTime: T0, limit: 5 }, MIN, now)).toBe(false);
  });
});

describe("closed-only cache writes (TA-043)", () => {
  afterEach(() => vi.restoreAllMocks());

  const kline = (open: number, closeTime: number, close = "1"): BinanceKline =>
    [open, "1", "1", "1", close, "1", closeTime];

  it("drops the still-forming candle", () => {
    const now = T0 + 2 * MIN + 5_000;
    const rows = closedCandleRows(
      [kline(T0, T0 + MIN - 1), kline(T0 + MIN, T0 + 2 * MIN - 1), kline(T0 + 2 * MIN, T0 + 3 * MIN - 1)],
      now,
    );
    expect(rows.map((r) => r.timestamp)).toEqual([T0, T0 + MIN]);
    expect(rows[0].closeTime).toBe(T0 + MIN - 1);
  });

  it("upserts closed candles so a frozen partial row is overwritten with final values", async () => {
    const bulkWrite = vi.spyOn(HistoricalDataCache, "bulkWrite").mockResolvedValue({} as never);
    const key = { symbol: "BTCUSDT", interval: "1m", marketType: "usdm" };
    await saveClosedKlines(key, [kline(T0, T0 + MIN - 1, "42"), kline(T0 + MIN, T0 + 2 * MIN - 1)], T0 + MIN + 1);

    expect(bulkWrite).toHaveBeenCalledTimes(1);
    const [ops, opts] = bulkWrite.mock.calls[0] as unknown as [
      Array<{ updateOne: { filter: object; update: { $set: { close: number } }; upsert: boolean } }>,
      object,
    ];
    expect(ops).toHaveLength(1); // the second candle is still open
    expect(ops[0].updateOne.filter).toEqual({ ...key, timestamp: T0 });
    expect(ops[0].updateOne.update.$set.close).toBe(42);
    expect(ops[0].updateOne.upsert).toBe(true);
    expect(opts).toEqual({ ordered: false });
  });

  it("writes nothing when every candle is still open", async () => {
    const bulkWrite = vi.spyOn(HistoricalDataCache, "bulkWrite").mockResolvedValue({} as never);
    await saveClosedKlines({ symbol: "X", interval: "1m", marketType: "usdm" }, [kline(T0, T0 + MIN - 1)], T0);
    expect(bulkWrite).not.toHaveBeenCalled();
  });
});
