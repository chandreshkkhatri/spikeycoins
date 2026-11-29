import { afterEach, describe, expect, it, vi } from "vitest";
import axios from "axios";
import type { RequestHandler, Response } from "express";
import router from "./historical-data";
import HistoricalDataCache from "../models/historical-data-cache";
import type { AuthenticatedRequest } from "../lib/auth-middleware";

interface Body {
  success?: boolean;
  cached?: boolean;
  data?: Array<{ date: string; close: number }>;
}

function invoke(query: Record<string, string>): Promise<Body> {
  const route = (router.stack as Array<{ route?: { path: string; stack: Array<{ handle: RequestHandler }> } }>)
    .find((l) => l.route?.path === "/")!.route!;
  const handler = route.stack.at(-1)!.handle;
  return new Promise((resolve, reject) => {
    const res = {
      status() { return res; },
      json(body: Body) { resolve(body); return res; },
    };
    handler({ query } as unknown as AuthenticatedRequest, res as unknown as Response, reject);
  });
}

const MIN = 60_000;

/** Stub HistoricalDataCache.find() to return `rows`, honouring the sort direction like Mongo. */
function stubCache(rows: Array<{ timestamp: number }>) {
  let direction = 1;
  const chain = {
    sort: (spec: { timestamp: number }) => { direction = spec.timestamp; return chain; },
    limit: () => chain,
    lean: () => Promise.resolve([...rows].sort((a, b) => direction * (a.timestamp - b.timestamp))),
  };
  vi.spyOn(HistoricalDataCache, "find").mockReturnValue(chain as never);
  vi.spyOn(HistoricalDataCache, "bulkWrite").mockResolvedValue({} as never);
  vi.spyOn(HistoricalDataCache, "insertMany").mockResolvedValue([] as never);
}

function stubBinance(closeValue: number) {
  const now = Date.now();
  const open = Math.floor(now / MIN) * MIN;
  return vi.spyOn(axios, "get").mockResolvedValue({
    data: [[open, "1", "1", "1", String(closeValue), "1", open + MIN - 1]],
  });
}

describe("GET /api/historical-data cache (TA-043 / TA-044)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("does not serve a legacy cache whose newest candle may be a frozen partial", async () => {
    // Looks fresh (newest candle opened a minute ago) and has no gaps, but was written by the
    // old insert-everything path: no closeTime, so the last row may be a still-forming candle.
    const newest = Math.floor(Date.now() / MIN) * MIN - MIN;
    stubCache(Array.from({ length: 50 }, (_, i) => ({
      timestamp: newest - (49 - i) * MIN, open: 1, high: 1, low: 1, close: 7, volume: 1,
    })));
    const binance = stubBinance(99);

    const body = await invoke({ vendor: "binance", symbol: "BTCUSDT", interval: "1m" });

    expect(binance).toHaveBeenCalled();
    expect(body.cached).toBeUndefined();
    expect(body.data?.at(-1)?.close).toBe(99);
  });

  it("does not stitch an older, disconnected cached block onto a history request", async () => {
    // Cache only holds 1000 closed candles from three days before the requested toDate.
    const toDate = Math.floor(Date.now() / MIN) * MIN - 10 * MIN;
    const blockEnd = toDate - 3 * 24 * 60 * MIN;
    stubCache(Array.from({ length: 1000 }, (_, i) => {
      const ts = blockEnd - (999 - i) * MIN;
      return { timestamp: ts, closeTime: ts + MIN - 1, open: 1, high: 1, low: 1, close: 7, volume: 1 };
    }));
    const binance = stubBinance(99);

    const body = await invoke({
      vendor: "binance", symbol: "BTCUSDT", interval: "1m", toDate: new Date(toDate).toISOString(),
    });

    expect(binance).toHaveBeenCalled();
    expect(body.cached).toBeUndefined();
  });

  it("serves a cache that fully covers a past range", async () => {
    const toDate = Math.floor(Date.now() / MIN) * MIN - 10 * MIN;
    stubCache(Array.from({ length: 1000 }, (_, i) => {
      const ts = toDate - (999 - i) * MIN;
      return { timestamp: ts, closeTime: ts + MIN - 1, open: 1, high: 1, low: 1, close: 7, volume: 1 };
    }));
    const binance = stubBinance(99);

    const body = await invoke({
      vendor: "binance", symbol: "BTCUSDT", interval: "1m", toDate: new Date(toDate).toISOString(),
    });

    expect(binance).not.toHaveBeenCalled();
    expect(body.cached).toBe(true);
    expect(body.data).toHaveLength(1000);
  });
});

describe("Upstox interval/date mapping (TA-064)", () => {
  it("treats 1M as a month and 1m as a minute", async () => {
    const { mapUpstoxInterval } = await import("./historical-data");
    expect(mapUpstoxInterval("1M")).toEqual({ upstoxInterval: "month", intervalMismatch: false });
    expect(mapUpstoxInterval("1m")).toEqual({ upstoxInterval: "1minute", intervalMismatch: false });
    expect(mapUpstoxInterval("1w")).toEqual({ upstoxInterval: "week", intervalMismatch: false });
    expect(mapUpstoxInterval("4h")).toEqual({ upstoxInterval: "day", intervalMismatch: true });
    expect(mapUpstoxInterval("15m")).toEqual({ upstoxInterval: "1minute", intervalMismatch: true });
  });

  it("converts ISO timestamps to the YYYY-MM-DD the Upstox URL expects", async () => {
    const { toUpstoxDate } = await import("./historical-data");
    expect(toUpstoxDate("2026-11-29T09:15:30.000Z")).toBe("2026-11-29");
    expect(toUpstoxDate("2026-11-29")).toBe("2026-11-29");
    expect(toUpstoxDate("not a date")).toBeUndefined();
    expect(toUpstoxDate(undefined)).toBeUndefined();
  });
});
