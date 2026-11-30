import type { ComponentProps } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import api from "@/lib/api";
import TradingWindow, { validateSlTpSides } from "./TradingWindow";

const createDefaultTradingData = () => ({
  orders: [],
  accountDetails: {
    equity: 1000,
    availableBalance: 1000,
    marginRatio: 12,
    maintenanceMargin: 25,
    positionValue: 300,
    actualLeverage: 3,
    unrealizedPNL: 15,
  },
  symbolInfo: {
    verified: true,
    tickSize: "0.01",
    stepSize: "0.001",
    minQty: 0,
    minNotional: 0,
    maxLeverage: 50,
  },
  existingPosition: null,
  refreshAll: vi.fn().mockResolvedValue(undefined),
  setActiveSymbol: vi.fn(),
  loading: false,
  lastRefresh: null,
  dataScope: { accountId: "acc-binance", symbol: "BTCUSDT", asOf: Date.now() - 10 },
  error: null,
});

const mockTradingData = createDefaultTradingData();

type TradingWindowProps = ComponentProps<typeof TradingWindow>;
type TradingDataState = typeof mockTradingData;
type TradingDataOverrides = Omit<
  Partial<TradingDataState>,
  "accountDetails" | "symbolInfo"
> & {
  accountDetails?: Partial<TradingDataState["accountDetails"]>;
  symbolInfo?: Partial<TradingDataState["symbolInfo"]>;
};

vi.mock("@/contexts/trading-data-context", () => ({
  useTradingData: () => mockTradingData,
}));

vi.mock("./MarketDepth", () => ({
  default: () => <div data-testid="market-depth" />,
}));

vi.mock("./MultiTimeframeChart", () => ({
  default: () => <div data-testid="multi-timeframe-chart" />,
}));

vi.mock("./TradingPanelTabs", () => ({
  default: () => <div data-testid="trading-panel-tabs" />,
}));

const mockAccount = {
  _id: "acc-binance",
  accountName: "Primary Binance",
  accountType: "binance" as const,
  isActive: true,
};

const baseProps: TradingWindowProps = {
  symbol: "BTCUSDT",
  currentPrice: 20000,
  accounts: [mockAccount],
  selectedAccount: mockAccount,
  marketType: "futures" as const,
  onOrderPlaced: vi.fn(),
  onSymbolSelect: vi.fn(),
};

const postSpy = vi.spyOn(api, "post");

function resetMockTradingData(overrides: TradingDataOverrides = {}) {
  const defaults = createDefaultTradingData();

  mockTradingData.orders = overrides.orders ?? defaults.orders;
  mockTradingData.accountDetails = {
    ...defaults.accountDetails,
    ...(overrides.accountDetails ?? {}),
  };
  mockTradingData.symbolInfo = {
    ...defaults.symbolInfo,
    ...(overrides.symbolInfo ?? {}),
  };
  mockTradingData.existingPosition =
    overrides.existingPosition ?? defaults.existingPosition;
  mockTradingData.refreshAll =
    overrides.refreshAll ?? vi.fn().mockResolvedValue(undefined);
  mockTradingData.setActiveSymbol = overrides.setActiveSymbol ?? vi.fn();
  mockTradingData.loading = overrides.loading ?? defaults.loading;
  mockTradingData.lastRefresh = overrides.lastRefresh ?? defaults.lastRefresh;
  mockTradingData.dataScope = overrides.dataScope ?? defaults.dataScope;
}

function seedManualOrderEntry(options: { userMaxLeverage?: number } = {}) {
  localStorage.setItem("spikeyCoins_useSlTpSlider", "false");
  localStorage.setItem("spikeyCoins_defaultRiskPercent", "0");
  localStorage.removeItem("spikeyCoins_defaultTakeProfitPercent");
  localStorage.removeItem("spikeyCoins_symbolLeverages");

  if (options.userMaxLeverage != null) {
    localStorage.setItem(
      "spikeyCoins_userMaxLeverage",
      String(options.userMaxLeverage)
    );
  } else {
    localStorage.removeItem("spikeyCoins_userMaxLeverage");
  }
}

function renderTradingWindow(
  propOverrides: Partial<TradingWindowProps> = {},
  renderOptions?: Parameters<typeof renderWithProviders>[1]
) {
  return renderWithProviders(
    <TradingWindow {...baseProps} {...propOverrides} />,
    renderOptions
  );
}

async function fillManualLimitOrder(
  user: ReturnType<typeof userEvent.setup>,
  values: {
    quantity?: string;
    price?: string;
    stopLoss?: string;
    takeProfit?: string;
  } = {}
) {
  const {
    quantity = "0.005",
    price = "20000",
    stopLoss = "19000",
    takeProfit = "",
  } = values;

  const quantityInput = screen.getByPlaceholderText("0.001") as HTMLInputElement;
  const priceInput = screen.getByPlaceholderText("20000.00") as HTMLInputElement;
  const stopLossInput = screen.getByPlaceholderText("SL Price") as HTMLInputElement;
  const takeProfitInput = screen.getByPlaceholderText("TP Price") as HTMLInputElement;

  await user.clear(quantityInput);
  if (quantity) {
    await user.type(quantityInput, quantity);
  }

  await user.clear(priceInput);
  if (price) {
    await user.type(priceInput, price);
  }

  await user.clear(stopLossInput);
  if (stopLoss) {
    await user.type(stopLossInput, stopLoss);
  }

  await user.clear(takeProfitInput);
  if (takeProfit) {
    await user.type(takeProfitInput, takeProfit);
  }

  return {
    quantityInput,
    priceInput,
    stopLossInput,
    takeProfitInput,
  };
}

describe("TradingWindow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    postSpy.mockReset();
    localStorage.clear();
    document.body.innerHTML = "";
    resetMockTradingData();
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("requires a trading account to be selected before submitting", async () => {
    const user = userEvent.setup();

    seedManualOrderEntry();
    renderTradingWindow({
      accounts: [{ ...mockAccount, _id: "" }],
      selectedAccount: undefined,
    });

    await user.click(screen.getByRole("button", { name: /buy btcusdt/i }));

    expect(
      await screen.findByText("Select a trading account.")
    ).toBeInTheDocument();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("preserves zero available funds instead of using equity or guessed sizing", () => {
    resetMockTradingData({ accountDetails: { availableBalance: 0, equity: 5000 } });
    renderTradingWindow();
    expect(screen.getByRole("button", { name: /buy btcusdt/i })).toBeDisabled();
    expect(screen.getByText("No available funds for a new position.")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("0.001")).toHaveValue(null);
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("rounds percentage quantities down to stay within the allocation", async () => {
    seedManualOrderEntry({ userMaxLeverage: 2 });
    resetMockTradingData({ accountDetails: { availableBalance: 999.5 } });
    renderTradingWindow();
    await waitFor(() => expect(screen.getByPlaceholderText("0.001")).toHaveValue(0));
  });

  it.each(["missing", "stale", "account", "symbol", "rules", "loading"])(
    "blocks sizing and submission for %s account inputs", (scenario) => {
      resetMockTradingData();
      if (scenario === "missing") mockTradingData.accountDetails.availableBalance = NaN;
      if (scenario === "stale") mockTradingData.dataScope.asOf = Date.now() - 91000;
      if (scenario === "account") mockTradingData.dataScope.accountId = "other-account";
      if (scenario === "symbol") mockTradingData.dataScope.symbol = "ETHUSDT";
      if (scenario === "rules") mockTradingData.symbolInfo.verified = false;
      if (scenario === "loading") mockTradingData.loading = true;
      renderTradingWindow();
      expect(screen.getByRole("button", { name: /buy btcusdt/i })).toBeDisabled();
      expect(screen.getByRole("status")).toBeInTheDocument();
      expect(screen.getByPlaceholderText("0.001")).toHaveValue(null);
      expect(postSpy).not.toHaveBeenCalled();
    }
  );

  it("rejects an order whose required margin exceeds available funds", async () => {
    seedManualOrderEntry();
    const user = userEvent.setup();
    renderTradingWindow();
    await fillManualLimitOrder(user, { quantity: "100" });
    await user.click(screen.getByRole("button", { name: /buy btcusdt/i }));
    expect(await screen.findByText("Order size exceeds available funds. Reduce the quantity.")).toBeInTheDocument();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("shows an error when submitting an invalid quantity", async () => {
    const user = userEvent.setup();

    seedManualOrderEntry();
    renderTradingWindow();

    const quantityInput = screen.getByPlaceholderText("0.001");
    await user.clear(quantityInput);
    await user.type(quantityInput, "0");

    await user.click(screen.getByRole("button", { name: /buy btcusdt/i }));

    expect(
      await screen.findByText("Please enter a valid quantity")
    ).toBeInTheDocument();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("requires a stop loss before submitting an order", async () => {
    const user = userEvent.setup();

    seedManualOrderEntry();
    renderTradingWindow();

    await fillManualLimitOrder(user, { stopLoss: "" });

    await user.click(screen.getByRole("button", { name: /buy btcusdt/i }));

    expect(
      await screen.findByText("Stop Loss is mandatory for risk management")
    ).toBeInTheDocument();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("requires a price for limit orders", async () => {
    const user = userEvent.setup();

    seedManualOrderEntry();
    renderTradingWindow();

    await fillManualLimitOrder(user, { price: "" });

    await user.click(screen.getByRole("button", { name: /buy btcusdt/i }));

    expect(await screen.findByText("Please enter a valid price")).toBeInTheDocument();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("rejects quantities below the exchange minimum", async () => {
    const user = userEvent.setup();

    resetMockTradingData({
      symbolInfo: {
        minQty: 0.01,
      },
    });
    seedManualOrderEntry();
    renderTradingWindow();

    await fillManualLimitOrder(user, { quantity: "0.005" });

    await user.click(screen.getByRole("button", { name: /buy btcusdt/i }));

    expect(
      await screen.findByText(
        "Quantity 0.005 is below minimum 0.01 for BTCUSDT. Please increase position size to at least 0.01."
      )
    ).toBeInTheDocument();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("rejects orders below the minimum notional threshold", async () => {
    const user = userEvent.setup();

    resetMockTradingData({
      symbolInfo: {
        minNotional: 160,
      },
    });
    seedManualOrderEntry();
    renderTradingWindow();

    await fillManualLimitOrder(user, {
      quantity: "0.004",
      price: "20000",
    });

    await user.click(screen.getByRole("button", { name: /buy btcusdt/i }));

    expect(
      await screen.findByText(
        "Order notional value 80.00 is below minimum 160 for BTCUSDT. Required quantity: 0.008 (at price 20000.00)"
      )
    ).toBeInTheDocument();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("submits a valid order, posts the expected payload, and resets the form", async () => {
    const user = userEvent.setup();
    const onOrderPlaced = vi.fn();

    postSpy.mockResolvedValueOnce({
      data: {
        success: true,
      },
    });

    seedManualOrderEntry();
    renderTradingWindow({ onOrderPlaced });

    const { quantityInput, priceInput, stopLossInput, takeProfitInput } =
      await fillManualLimitOrder(user, {
        quantity: "0.005",
        price: "20010",
        stopLoss: "19000",
        takeProfit: "21000",
      });

    await user.click(screen.getByRole("button", { name: /buy btcusdt/i }));

    expect(
      await screen.findByText("BUY order placed successfully for 0.005 BTCUSDT")
    ).toBeInTheDocument();
    expect(postSpy).toHaveBeenCalledWith("/orders/place", {
      accountId: mockAccount._id,
      symbol: "BTCUSDT",
      side: "BUY",
      type: "LIMIT",
      quantity: 0.005,
      price: 20010,
      reduceOnly: false,
      leverage: 20,
      stopLoss: 19000,
      takeProfit: 21000,
    });
    expect(onOrderPlaced).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(quantityInput.value).toBe("");
      // Reset uses currentPrice.toFixed(<tick decimals>) with tick 0.01. user-event < 14.6.13
      // reported a stale UI value ("20000") here instead of the DOM value.
      expect(priceInput.value).toBe("20000.00");
      expect(stopLossInput.value).toBe("");
      expect(takeProfitInput.value).toBe("");
    });
  });

  it("preserves retry state for SL/TP warnings and retries failed orders", async () => {
    const user = userEvent.setup();

    postSpy
      .mockResolvedValueOnce({
        data: {
          success: true,
          warnings: [
            { type: "sl_failed", message: "SL leg failed" },
            { type: "tp_failed", message: "TP leg failed" },
          ],
        },
      })
      .mockResolvedValueOnce({ data: { success: true } })
      .mockResolvedValueOnce({ data: { success: true } });

    seedManualOrderEntry();
    renderTradingWindow();

    const { quantityInput } = await fillManualLimitOrder(user, {
      quantity: "0.005",
      price: "20000",
      stopLoss: "19000",
      takeProfit: "21000",
    });

    await user.click(screen.getByRole("button", { name: /buy btcusdt/i }));

    expect(
      await screen.findByText(
        "BUY order placed successfully for 0.005 BTCUSDT ⚠️ Warning: SL leg failed; TP leg failed"
      )
    ).toBeInTheDocument();
    expect(await screen.findByText("SL/TP Warning: SL leg failed; TP leg failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry sl\/tp orders/i })).toBeInTheDocument();
    expect(quantityInput.value).toBe("0.005");

    await user.click(screen.getByRole("button", { name: /retry sl\/tp orders/i }));

    expect(await screen.findByText("Successfully retried: SL, TP")).toBeInTheDocument();
    expect(postSpy).toHaveBeenCalledTimes(3);
    expect(postSpy.mock.calls[1]).toEqual([
      "/orders/place",
      {
        accountId: mockAccount._id,
        symbol: "BTCUSDT",
        side: "SELL",
        type: "STOP_MARKET",
        stopPrice: 19000,
        quantity: 0.005,
        reduceOnly: true,
        closePosition: undefined,
      },
    ]);
    expect(postSpy.mock.calls[2]).toEqual([
      "/orders/place",
      {
        accountId: mockAccount._id,
        symbol: "BTCUSDT",
        side: "SELL",
        type: "TAKE_PROFIT_MARKET",
        stopPrice: 21000,
        quantity: 0.005,
        reduceOnly: true,
        closePosition: undefined,
      },
    ]);

    await waitFor(() => {
      expect(quantityInput.value).toBe("");
    });
    expect(
      screen.queryByRole("button", { name: /retry sl\/tp orders/i })
    ).not.toBeInTheDocument();
  });

  it.each([
    [
      "response details",
      { response: { data: { details: "Detailed failure" } }, message: "fallback" },
      "Detailed failure",
    ],
    [
      "response error",
      { response: { data: { error: "Generic server error" } }, message: "fallback" },
      "Generic server error",
    ],
    ["plain error message", { message: "Network down" }, "Network down"],
  ])(
    "shows the best available API error from the %s branch",
    async (_label, rejection, expectedMessage) => {
      const user = userEvent.setup();

      postSpy.mockRejectedValueOnce(rejection);

      seedManualOrderEntry();
      renderTradingWindow();

      await fillManualLimitOrder(user, {
        quantity: "0.005",
        price: "20000",
        stopLoss: "19000",
      });

      await user.click(screen.getByRole("button", { name: /buy btcusdt/i }));

      expect(await screen.findByText(expectedMessage)).toBeInTheDocument();
    }
  );

  it("blocks signed-out demo trading in the UI and prevents submission", async () => {
    const user = userEvent.setup();
    const demoAccount = {
      ...mockAccount,
      _id: "acc-demo",
      accountName: "Demo Binance",
      isDemo: true,
    };

    seedManualOrderEntry();
    renderTradingWindow(
      {
        accounts: [demoAccount],
        selectedAccount: demoAccount,
      },
      {
        authState: {
          isLoggedIn: false,
        },
      }
    );

    const button = screen.getByRole("button", { name: /sign in to trade/i });
    expect(button).toBeDisabled();
    expect(
      screen.getByText("Sign in to enable demo trading with testnet funds")
    ).toBeInTheDocument();

    await user.click(button);
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("renders form fields from updated trading context snapshots", async () => {
    seedManualOrderEntry();
    const view = renderTradingWindow();

    expect(screen.getByPlaceholderText("20000.00")).toHaveAttribute("step", "0.01");

    view.unmount();
    resetMockTradingData({
      accountDetails: {
        equity: 2500,
        availableBalance: 2500,
      },
      symbolInfo: {
        tickSize: "0.10",
        minQty: 0.01,
        minNotional: 50,
        maxLeverage: 25,
      },
    });
    renderTradingWindow();

    await waitFor(() => {
      expect(screen.getByPlaceholderText("20000.00")).toHaveAttribute("step", "0.10");
      expect(screen.getByText("Min qty: 0.01")).toBeInTheDocument();
      expect(
        screen.getByText("Min notional: $50 (at 20000.00 price)")
      ).toBeInTheDocument();
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      expect(screen.getAllByText("$2500.00").length).toBeGreaterThan(0);
    });
  });

  it("caps the leverage slider using the persisted user maximum", async () => {
    seedManualOrderEntry({ userMaxLeverage: 7 });
    renderTradingWindow();

    const sliders = screen.getAllByRole("slider");
    const leverageSlider = sliders[sliders.length - 1];

    await waitFor(() => {
      expect(leverageSlider).toHaveAttribute("aria-valuemax", "7");
      expect(leverageSlider).toHaveAttribute("aria-valuenow", "7");
    });
  });
  // --- Terminal audit regressions (docs/TERMINAL_AUDIT.md) ---

  it("TA-001: clears quantity and SL/TP when the symbol changes", async () => {
    const user = userEvent.setup();

    seedManualOrderEntry();
    const { rerender } = renderTradingWindow();

    const { quantityInput, stopLossInput, takeProfitInput } = await fillManualLimitOrder(user, {
      quantity: "1.5",
      stopLoss: "19000",
      takeProfit: "21000",
    });
    expect(quantityInput.value).toBe("1.5");

    rerender(<TradingWindow {...baseProps} symbol="ETHUSDT" currentPrice={3000} />);

    // Cleared, not carried over. The mocked context still describes BTCUSDT, so the form
    // must also not re-size from it: it waits for verified funds/rules for ETHUSDT.
    await waitFor(() => {
      expect(quantityInput.value).toBe("");
      expect(stopLossInput.value).toBe("");
      expect(takeProfitInput.value).toBe("");
    });
  });

  it("TA-010: blocks a BUY whose stop loss is above the entry price", async () => {
    const user = userEvent.setup();

    seedManualOrderEntry();
    renderTradingWindow();

    await fillManualLimitOrder(user, { price: "20000", stopLoss: "20500" });
    await user.click(screen.getByRole("button", { name: /buy btcusdt/i }));

    expect(
      await screen.findByText("Stop Loss 20500 must be below the limit price 20000 for a BUY order")
    ).toBeInTheDocument();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("TA-010: flipping BUY to SELL clears SL/TP so a long-side stop can't reach a short", async () => {
    const user = userEvent.setup();

    seedManualOrderEntry();
    renderTradingWindow();

    const { stopLossInput, takeProfitInput } = await fillManualLimitOrder(user, {
      stopLoss: "19000",
      takeProfit: "21000",
    });

    await user.click(screen.getByRole("button", { name: /^sell$/i }));

    expect(stopLossInput.value).toBe("");
    expect(takeProfitInput.value).toBe("");

    await user.click(screen.getByRole("button", { name: /sell btcusdt/i }));
    expect(
      await screen.findByText("Stop Loss is mandatory for risk management")
    ).toBeInTheDocument();
    expect(postSpy).not.toHaveBeenCalled();
  });

  it("TA-011: shows the server's error detail when an SL retry fails", async () => {
    const user = userEvent.setup();

    postSpy
      .mockResolvedValueOnce({
        data: { success: true, warnings: [{ type: "sl_failed", message: "SL leg failed" }] },
      })
      .mockRejectedValueOnce({
        message: "Request failed with status code 400",
        response: { data: { error: "Order would immediately trigger." } },
      });

    seedManualOrderEntry();
    renderTradingWindow();

    await fillManualLimitOrder(user, { stopLoss: "19000" });
    await user.click(screen.getByRole("button", { name: /buy btcusdt/i }));
    await user.click(await screen.findByRole("button", { name: /retry sl\/tp orders/i }));

    expect(
      await screen.findByText("Retry failed for: SL: Order would immediately trigger.")
    ).toBeInTheDocument();
  });
});
describe("validateSlTpSides", () => {
  const base = { entryPrice: 100, entryLabel: "limit", takeProfit: "" };

  it.each([
    ["BUY", "95", "", null],
    ["BUY", "105", "", "Stop Loss 105 must be below the limit price 100 for a BUY order"],
    ["BUY", "100", "", "Stop Loss 100 must be below the limit price 100 for a BUY order"],
    ["SELL", "105", "", null],
    ["SELL", "95", "", "Stop Loss 95 must be above the limit price 100 for a SELL order"],
    ["BUY", "95", "110", null],
    ["BUY", "95", "90", "Take Profit 90 must be above the limit price 100 for a BUY order"],
    ["SELL", "105", "110", "Take Profit 110 must be below the limit price 100 for a SELL order"],
    ["BUY", "95", "-5", "Please enter a valid Take Profit price, or leave it empty"],
    ["BUY", "", "", "Stop Loss is mandatory for risk management"],
  ] as const)("%s SL=%s TP=%s", (side, stopLoss, takeProfit, expected) => {
    expect(validateSlTpSides({ ...base, side, stopLoss, takeProfit })).toBe(expected);
  });

  it("refuses to validate without a live entry price", () => {
    expect(
      validateSlTpSides({ ...base, side: "BUY", stopLoss: "95", entryPrice: 0 })
    ).toMatch(/Live price unavailable/);
  });
});

describe("TradingWindow order types and reduce-only (TA-015 / TA-018)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    postSpy.mockReset();
    localStorage.clear();
    resetMockTradingData();
  });

  it("only offers order types the form can actually submit", () => {
    seedManualOrderEntry();
    renderTradingWindow();
    const typeSelect = screen.getByDisplayValue("Limit") as HTMLSelectElement;
    expect(Array.from(typeSelect.options).map((o) => o.value)).toEqual(["MARKET", "LIMIT"]);
  });

  it("submits a reduce-only order without a stop loss and without attaching SL/TP", async () => {
    const user = userEvent.setup();
    postSpy.mockResolvedValueOnce({ data: { success: true } });
    seedManualOrderEntry();
    renderTradingWindow();

    await fillManualLimitOrder(user, { quantity: "0.005", price: "20000", stopLoss: "" });
    await user.click(screen.getByLabelText("Yes"));
    await user.click(screen.getByRole("button", { name: /buy btcusdt/i }));

    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    const payload = postSpy.mock.calls[0][1] as Record<string, unknown>;
    expect(payload).toMatchObject({ reduceOnly: true, quantity: 0.005 });
    expect(payload).not.toHaveProperty("stopLoss");
    expect(payload).not.toHaveProperty("takeProfit");
  });
});
