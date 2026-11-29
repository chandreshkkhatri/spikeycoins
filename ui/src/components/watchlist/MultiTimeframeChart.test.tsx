import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";

// --- lightweight-charts stub ---------------------------------------------------------------
// A permissive deep stub: every property is callable and returns another stub, so the chart
// code can call whatever API it likes. Only setData/update are recorded.
const setDataCalls: Array<{ chartId: number; data: Array<{ close: number }> }> = [];
const updateSpy = vi.fn();
let chartCounter = 0;

function deepStub(chartId: number): unknown {
  const fn = () => {};
  return new Proxy(fn, {
    get(_target, prop) {
      if (prop === Symbol.toPrimitive) return () => 0;
      if (prop === "then") return undefined; // not a thenable
      if (prop === "setData") {
        return (data: Array<{ close: number }>) => setDataCalls.push({ chartId, data });
      }
      if (prop === "update") return updateSpy;
      if (prop === "data") return () => [];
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

import MultiTimeframeChart from "./MultiTimeframeChart";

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
  const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://localhost");
    const symbol = url.searchParams.get("symbol") || "";
    const now = Date.now();
    const data = Array.from({ length: 5 }, (_, i) => {
      const close = closeFor(symbol);
      return { date: now - (5 - i) * 60_000, open: close, high: close, low: close, close };
    });
    return new Response(JSON.stringify({ data }), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

// Chart init waits ~650ms and live updates tick every second; allow headroom on slow CI.
describe("MultiTimeframeChart lifecycle (TA-005)", { timeout: 15000 }, () => {
  beforeEach(() => {
    localStorage.clear();
    setDataCalls.length = 0;
    updateSpy.mockClear();
    createChartSpy.mockClear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("enables live candle updates even when a per-chart timeframe override is saved", async () => {
    seedSettings({ 0: "15m" });
    const fetchSpy = stubHistoricalData();

    render(<MultiTimeframeChart symbol="BTCUSDT" accountType="binance" marketType="futures" currentPrice={101} />);

    // The override is honoured by the init load...
    await waitFor(() =>
      expect(fetchSpy.mock.calls.some(([u]) => String(u).includes("interval=15m"))).toBe(true)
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
