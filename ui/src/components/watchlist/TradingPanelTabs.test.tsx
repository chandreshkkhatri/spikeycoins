import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import api from "@/lib/api";
import TradingPanelTabs from "./TradingPanelTabs";

interface MockPosition {
  id: string;
  symbol: string;
  size: number;
  entryPrice: number;
  markPrice?: number;
  pnl: number;
  leverage: number;
}

const tradingData = vi.hoisted(() => ({
  positions: [] as MockPosition[],
  orders: [] as unknown[],
  accountDetails: { equity: 0, availableBalance: 0 },
  refreshAll: async () => {},
  error: null as string | null,
  lastRefresh: null as number | null,
}));
vi.mock("@/contexts/trading-data-context", () => ({
  useTradingData: () => tradingData,
}));

const account = { _id: "acc-1", accountName: "Main", accountType: "binance" as const, isActive: true };
let post: ReturnType<typeof vi.spyOn<typeof api, "post">>;

function longPosition(overrides: Partial<MockPosition> = {}): MockPosition {
  return { id: "BTCUSDT", symbol: "BTCUSDT", size: 1, entryPrice: 100, pnl: 0, leverage: 5, ...overrides };
}

function slControls() {
  const button = screen.getByTitle("Set Stop Loss");
  const [priceInput] = Array.from(button.parentElement!.querySelectorAll("input"));
  return { button, priceInput };
}

describe("TradingPanelTabs position actions", () => {
  beforeEach(() => {
    // Fresh spy per test: restoreAllMocks() in afterEach detaches module-level spies
    post = vi.spyOn(api, "post").mockResolvedValue({ data: { success: true } });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    vi.spyOn(window, "alert").mockImplementation(() => {});
    tradingData.orders = [];
  });
  afterEach(() => vi.restoreAllMocks());

  // TA-014: checks used the entry price instead of the market
  it("lets a profitable LONG move its stop above entry (break-even or better)", async () => {
    const user = userEvent.setup();
    tradingData.positions = [longPosition({ entryPrice: 100, markPrice: 120 })];
    renderWithProviders(<TradingPanelTabs selectedAccount={account} />);

    const { button, priceInput } = slControls();
    await user.clear(priceInput);
    await user.type(priceInput, "110");
    await user.click(button);

    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0][1]).toMatchObject({ type: "STOP_MARKET", side: "SELL", stopPrice: "110" });
  });

  it("blocks a LONG stop between mark and entry that would trigger immediately", async () => {
    const user = userEvent.setup();
    tradingData.positions = [longPosition({ entryPrice: 100, markPrice: 90 })];
    renderWithProviders(<TradingPanelTabs selectedAccount={account} />);

    const { button, priceInput } = slControls();
    await user.clear(priceInput);
    await user.type(priceInput, "95");
    await user.click(button);

    expect(window.alert).toHaveBeenCalledWith(expect.stringMatching(/below the mark price \(90\)/));
    expect(post).not.toHaveBeenCalled();
  });

  // TA-032: the close quantity was seeded once and never followed the position size
  it("re-seeds an untouched close quantity when the position grows, and closes the full size", async () => {
    const user = userEvent.setup();
    tradingData.positions = [longPosition({ size: 1, markPrice: 100 })];
    const { rerender } = renderWithProviders(<TradingPanelTabs selectedAccount={account} />);
    const qtyInput = screen.getByPlaceholderText("Qty") as HTMLInputElement;
    expect(qtyInput.value).toBe("1");

    tradingData.positions = [longPosition({ size: 2, markPrice: 100 })];
    rerender(<TradingPanelTabs selectedAccount={account} refreshTrigger={1} />);
    await waitFor(() => expect(qtyInput.value).toBe("2"));

    await user.click(screen.getByRole("button", { name: "Mkt" }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0][1]).toMatchObject({ type: "MARKET", side: "SELL", quantity: 2, reduceOnly: true });
  });

  it("caps a close larger than the position at the position size", async () => {
    const user = userEvent.setup();
    tradingData.positions = [longPosition({ size: 2, markPrice: 100 })];
    renderWithProviders(<TradingPanelTabs selectedAccount={account} />);

    const qtyInput = screen.getByPlaceholderText("Qty");
    await user.clear(qtyInput);
    await user.type(qtyInput, "5");
    await user.click(screen.getByRole("button", { name: "Mkt" }));

    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0][1]).toMatchObject({ quantity: 2 });
  });

  // TA-034: a slow history response for the previous account must not replace the new one
  it("drops a late order-history response for the previous account", async () => {
    const user = userEvent.setup();
    tradingData.positions = [];
    const held: Record<string, (value: unknown) => void> = {};
    vi.spyOn(api, "get").mockImplementation(((url: string) => {
      const accountId = new URL(url, "http://x").searchParams.get("accountId") || "";
      const isOrders = url.includes("order-history");
      if (accountId === "acc-1") {
        return new Promise((resolve) => { held[isOrders ? "orders" : "trades"] = resolve; });
      }
      return Promise.resolve({
        data: isOrders
          ? { success: true, orders: [{ id: "b1", symbol: "ETHUSDT", side: "BUY", type: "LIMIT", status: "FILLED", time: 1 }] }
          : { success: true, trades: [] },
      });
    }) as typeof api.get);

    const accountB = { ...account, _id: "acc-2", accountName: "Second" };
    const { rerender } = renderWithProviders(<TradingPanelTabs selectedAccount={account} />);
    await user.click(screen.getByRole("tab", { name: /history/i }));
    await waitFor(() => expect(held.orders).toBeDefined());

    rerender(<TradingPanelTabs selectedAccount={accountB} />);
    await waitFor(() => expect(screen.getByText("Order History (1)")).toBeInTheDocument());

    // Now account A's older request finally answers with three orders
    held.orders({ data: { success: true, orders: [1, 2, 3].map((i) => ({ id: `a${i}`, symbol: "BTCUSDT", status: "FILLED", time: i })) } });
    held.trades({ data: { success: true, trades: [] } });
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText("Order History (1)")).toBeInTheDocument();
  });
});
