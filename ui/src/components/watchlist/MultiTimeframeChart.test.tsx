import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";

// --- lightweight-charts stub ---------------------------------------------------------------
// A permissive deep stub: every property is callable and returns another stub, so the chart
// code can call whatever API it likes. Only setData/update are recorded.
const setDataCalls: Array<{ chartId: number; data: Array<{ close: number; time?: number }> }> = [];
// Last candle data set per chart, so series.data() behaves like the real series
const seriesData = new Map<number, Array<{ close: number; time?: number }>>();
const updateSpy = vi.fn();
let chartCounter = 0;

function deepStub(chartId: number): unknown {
  const fn = () => {};
  return new Proxy(fn, {
    get(_target, prop) {
      if (prop === Symbol.toPrimitive) return () => 0;
      if (prop === "then") return undefined; // not a thenable
      if (prop === "setData") {
        return (data: Array<{ close: number; time?: number }>) => {
          setDataCalls.push({ chartId, data });
          if (data[0]?.close !== undefined) seriesData.set(chartId, data);
        };
      }
      if (prop === "update") return updateSpy;
      if (prop === "data") return () => seriesData.get(chartId) ?? [];
      return deepStub(chartId);
    },
    apply() {
      return deepStub(chartId);
    },
  });
}

const createChartSpy = vi.fn(() => deepStub(++chartCounter));
vi.mock("lightweight-charts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lightweight-charts")>()),
  createChart: (...args: unknown[]) => createChartSpy(...(args as [])),
}));

// IndexedDB cache: every method is an async no-op (cache miss)
vi.mock("@/lib/chart-cache", () => ({
  default: new Proxy({}, { get: () => async () => null }),
}));

import api from "@/lib/api";
import MultiTimeframeChart, { getCandlePeriod } from "./MultiTimeframeChart";

type GetConfig = { params?: Record<string, string> };
/** Stub api.get("/historical-data") with a candle factory; returns the spy. */
function stubApiCandles(makeCandles: (params: Record<string, string>) => object[]) {
  return vi.spyOn(api, "get").mockImplementation((async (_url: string, config?: GetConfig) => ({
    data: { data: makeCandles(config?.params ?? {}) },
  })) as unknown as typeof api.get);
}
const intervalOf = (call: unknown[]) => (call[1] as GetConfig | undefined)?.params?.interval;

const DEFAULT_TIMEFRAMES = [
  { interval: "1d", label: "1 Day", index: 0 },
  { interval: "4h", label: "4 Hours", index: 1 },
  { interval: "1h", label: "1 Hour", index: 2 },
  { interval: "5m", label: "5 Minutes", index: 3 },
];

function seedSettings(chartTimeframes: Record<number, string>) {
  localStorage.setItem(
    "spikeyCoins_chartSettings",
    JSON.stringify({
      version: 2,
      selectedTimeframes: DEFAULT_TIMEFRAMES,
      chartTimeframes,
      autoScale: false,
      isLogScale: false,
      isCollapsed: false,
      collapsedCharts: {},
      zoomLevels: {},
    })
  );
}

/** /api/historical-data stub: candles whose close encodes the requested symbol. */
function stubHistoricalData() {
  const closeFor = (symbol: string) => (symbol.startsWith("ETH") ? 2000 : 100);
  return stubApiCandles((params) => {
    const now = Date.now();
    const close = closeFor(params.symbol || "");
    return Array.from({ length: 5 }, (_, i) => ({
      date: now - (5 - i) * 60_000, open: close, high: close, low: close, close,
    }));
  });
}

// Chart init waits ~650ms and live updates tick every second; allow headroom on slow CI.
describe("MultiTimeframeChart lifecycle (TA-005)", { timeout: 15000 }, () => {
  beforeEach(() => {
    localStorage.clear();
    setDataCalls.length = 0;
    seriesData.clear();
    updateSpy.mockClear();
    createChartSpy.mockClear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("enables live candle updates even when a per-chart timeframe override is saved", async () => {
    seedSettings({ 0: "15m" });
    const fetchSpy = stubHistoricalData();

    render(<MultiTimeframeChart symbol="BTCUSDT" accountType="binance" marketType="futures" currentPrice={101} />);

    // The override is honoured by the init load...
    await waitFor(() =>
      expect(fetchSpy.mock.calls.some((call) => intervalOf(call) === "15m")).toBe(true)
    , { timeout: 3000 });
    // ...and init completes, so the per-second live update starts touching the series.
    await waitFor(() => expect(updateSpy).toHaveBeenCalled(), { timeout: 4000 });
  });

  it("rebuilds and reloads charts for the new symbol after a switch", async () => {
    seedSettings({ 0: "15m" });
    stubHistoricalData();

    const { rerender } = render(
      <MultiTimeframeChart symbol="BTCUSDT" accountType="binance" marketType="futures" currentPrice={101} />
    );
    await waitFor(() => expect(updateSpy).toHaveBeenCalled(), { timeout: 4000 });
    const chartsBeforeSwitch = createChartSpy.mock.calls.length;

    rerender(
      <MultiTimeframeChart symbol="ETHUSDT" accountType="binance" marketType="futures" currentPrice={2001} />
    );

    // New charts are created (the old ones were removed) and receive ETH candles.
    await waitFor(() => {
      expect(createChartSpy.mock.calls.length).toBeGreaterThan(chartsBeforeSwitch);
      const newCharts = setDataCalls.filter((c) => c.chartId > chartsBeforeSwitch);
      expect(newCharts.some((c) => c.data[0]?.close === 2000)).toBe(true);
    }, { timeout: 4000 });
    // No chart created before the switch may receive the new symbol's data.
    expect(
      setDataCalls.some((c) => c.chartId <= chartsBeforeSwitch && c.data[0]?.close === 2000)
    ).toBe(false);
  });

  it("builds each chart once on mount", async () => {
    stubHistoricalData();
    render(<MultiTimeframeChart symbol="BTCUSDT" accountType="binance" marketType="futures" currentPrice={101} />);
    await waitFor(() => expect(updateSpy).toHaveBeenCalled(), { timeout: 4000 });
    expect(createChartSpy).toHaveBeenCalledTimes(DEFAULT_TIMEFRAMES.length);
  });
});

describe("getCandlePeriod (TA-045)", () => {
  const at = (iso: string) => Date.parse(iso);

  it("aligns weekly candles to Monday 00:00 UTC", () => {
    // Thursday 2026-11-26 → week opened Monday 2026-11-23
    expect(getCandlePeriod("1w", at("2026-11-26T15:00:00Z"))).toEqual({
      start: at("2026-11-23T00:00:00Z"), end: at("2026-11-30T00:00:00Z"),
    });
    // Monday exactly at the open belongs to the new week
    expect(getCandlePeriod("1w", at("2026-11-30T00:00:00Z"))?.start).toBe(at("2026-11-30T00:00:00Z"));
  });

  it("aligns monthly candles to calendar months", () => {
    expect(getCandlePeriod("1M", at("2026-02-14T08:00:00Z"))).toEqual({
      start: at("2026-02-01T00:00:00Z"), end: at("2026-03-01T00:00:00Z"),
    });
    expect(getCandlePeriod("1M", at("2026-12-31T23:59:59Z"))?.end).toBe(at("2027-01-01T00:00:00Z"));
  });

  it("keeps epoch alignment for intraday and daily candles", () => {
    expect(getCandlePeriod("4h", at("2026-11-29T13:30:00Z"))?.start).toBe(at("2026-11-29T12:00:00Z"));
    expect(getCandlePeriod("1d", at("2026-11-29T13:30:00Z"))?.start).toBe(at("2026-11-29T00:00:00Z"));
    expect(getCandlePeriod("15m", at("2026-11-29T13:37:00Z"))?.start).toBe(at("2026-11-29T13:30:00Z"));
    expect(getCandlePeriod("nope", 0)).toBeNull();
  });
});

describe("MultiTimeframeChart candle-close refresh (TA-046)", { timeout: 20000 }, () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("refreshes only the chart whose candle closed, and keeps its older history", async () => {
    localStorage.clear();
    setDataCalls.length = 0;
    seriesData.clear();
    localStorage.setItem(
      "spikeyCoins_chartSettings",
      JSON.stringify({
        version: 2,
        selectedTimeframes: [
          { interval: "1m", label: "1 Minute", index: 0 },
          { interval: "1d", label: "1 Day", index: 1 },
        ],
        chartTimeframes: {},
        autoScale: false, isLogScale: false, isCollapsed: false, collapsedCharts: {}, zoomLevels: {},
      })
    );
    // Start 3s before a minute boundary; Date advances with real time
    const boundary = Math.ceil(Date.now() / 60_000) * 60_000 + 60_000;
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true, now: boundary - 3_000 });

    const fetchSpy = stubApiCandles((params) => {
      const step = params.interval === "1d" ? 86_400_000 : 60_000;
      const last = Math.floor(Date.now() / step) * step;
      return Array.from({ length: 5 }, (_, i) => ({
        date: last - (4 - i) * step, open: 1, high: 1, low: 1, close: 1,
      }));
    });

    render(<MultiTimeframeChart symbol="BTCUSDT" accountType="binance" marketType="futures" currentPrice={101} />);
    await waitFor(() => expect(seriesData.size).toBe(2), { timeout: 4000 });
    const calls = (interval: string) =>
      fetchSpy.mock.calls.filter((call) => intervalOf(call) === interval).length;
    const minuteCallsBefore = calls("1m");
    const dayCallsBefore = calls("1d");

    // Cross the minute boundary: only the 1m chart's candle closes
    await waitFor(() => expect(calls("1m")).toBeGreaterThan(minuteCallsBefore), { timeout: 6000 });
    expect(calls("1d")).toBe(dayCallsBefore);

    // The refreshed page is merged: the candle that scrolled out of the fresh page is kept
    await waitFor(() => {
      const merged = Array.from(seriesData.values()).find((d) => d.length === 6);
      expect(merged).toBeDefined();
    });
  });
});

describe("MultiTimeframeChart data requests (TA-051)", { timeout: 15000 }, () => {
  afterEach(() => vi.restoreAllMocks());

  it("goes through the api client (token refresh) and surfaces the server's error message", async () => {
    localStorage.clear();
    const get = vi.spyOn(api, "get").mockRejectedValue({
      response: { status: 429, data: { error: "Rate limited by Binance" } },
    });
    render(<MultiTimeframeChart symbol="BTCUSDT" accountId="acc-1" accountType="binance" marketType="futures" currentPrice={101} />);

    expect((await screen.findAllByText(/Rate limited by Binance/, {}, { timeout: 4000 })).length).toBeGreaterThan(0);
    expect(get).toHaveBeenCalledWith("/historical-data", expect.objectContaining({
      params: expect.objectContaining({ accountId: "acc-1", symbol: "BTCUSDT" }),
    }));
  });
});
