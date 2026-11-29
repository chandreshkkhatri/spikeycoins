import { describe, it, expect, vi } from "vitest";
import {
  roundToPrecision,
  validateStopPrice,
  placeFuturesOrderWithRisk,
} from "./binance-futures-order.service";
import { BinanceService } from "./binance-service";
import { BinanceFuturesService } from "./binance-futures.service";

function makeMockBinanceService(overrides: Record<string, unknown> = {}) {
  const defaultExchangeInfo = {
    symbols: [
      {
        symbol: "BTCUSDT",
        quantityPrecision: 3,
        pricePrecision: 2,
        filters: [
          { filterType: "LOT_SIZE", minQty: "0.001", stepSize: "0.001" },
          { filterType: "MIN_NOTIONAL", notional: "5.0" },
        ],
      },
      {
        symbol: "ETHUSDT",
        quantityPrecision: 2,
        pricePrecision: 2,
        filters: [
          { filterType: "LOT_SIZE", minQty: "0.01", stepSize: "0.01" },
          { filterType: "MIN_NOTIONAL", notional: "5.0" },
        ],
      },
    ],
  };

  const mockService = {
    getFuturesExchangeInfo: vi.fn().mockResolvedValue(defaultExchangeInfo),
    changeFuturesLeverage: vi.fn().mockResolvedValue({ symbol: "BTCUSDT", leverage: 10 }),
    getFuturesMarkPrice: vi.fn().mockResolvedValue(65000.0),
    placeFuturesOrder: vi.fn().mockResolvedValue({ orderId: "main-order-123", status: "NEW" }),
    placeFuturesAlgoOrder: vi.fn().mockResolvedValue({ orderId: "algo-order-456", status: "NEW" }),
    cancelFuturesSlTpOrders: vi.fn().mockResolvedValue([{ orderId: "canceled-1" }]),
    ...overrides,
  };

  return mockService as unknown as BinanceService;
}

describe("binance-futures-order.service", () => {
  describe("roundToPrecision", () => {
    it("should round to specified decimals", () => {
      expect(roundToPrecision(1.23456, 2)).toBe(1.23);
      expect(roundToPrecision(1.23456, 4)).toBe(1.2346);
    });

    it("should snap to step size if stepSize is positive", () => {
      // step 0.01, precision 2 -> value 0.137 snaped to 0.14
      expect(roundToPrecision(0.137, 2, 0.01)).toBe(0.14);
      expect(roundToPrecision(0.133, 2, 0.01)).toBe(0.13);
      expect(roundToPrecision(0.135, 2, 0.01)).toBe(0.14);
      
      // step 0.005
      expect(roundToPrecision(0.137, 3, 0.005)).toBe(0.135);
      expect(roundToPrecision(0.138, 3, 0.005)).toBe(0.140);
    });

    it("should bypass step snapping if stepSize is 0", () => {
      expect(roundToPrecision(0.137, 3, 0)).toBe(0.137);
    });
  });

  describe("validateStopPrice", () => {
    it("should validate Stop Loss relative to mark price for LONG (BUY)", () => {
      // mark = 100, tolerance = 0.001 -> mark * (1 - tolerance) = 99.9
      // SL price < 99.9 is valid
      expect(validateStopPrice(98, 100, "BUY", "SL").valid).toBe(true);
      expect(validateStopPrice(99.8, 100, "BUY", "SL").valid).toBe(true);
      expect(validateStopPrice(100, 100, "BUY", "SL").valid).toBe(false);
      expect(validateStopPrice(101, 100, "BUY", "SL").valid).toBe(false);
    });

    it("should validate Stop Loss relative to mark price for SHORT (SELL)", () => {
      // mark = 100, tolerance = 0.001 -> mark * (1 + tolerance) = 100.1
      // SL price > 100.1 is valid
      expect(validateStopPrice(102, 100, "SELL", "SL").valid).toBe(true);
      expect(validateStopPrice(100.2, 100, "SELL", "SL").valid).toBe(true);
      expect(validateStopPrice(100, 100, "SELL", "SL").valid).toBe(false);
      expect(validateStopPrice(99, 100, "SELL", "SL").valid).toBe(false);
    });

    it("should validate Take Profit relative to mark price for LONG (BUY)", () => {
      // mark = 100, tolerance = 0.001 -> mark * (1 + tolerance) = 100.1
      // TP price > 100.1 is valid
      expect(validateStopPrice(105, 100, "BUY", "TP").valid).toBe(true);
      expect(validateStopPrice(100.2, 100, "BUY", "TP").valid).toBe(true);
      expect(validateStopPrice(100, 100, "BUY", "TP").valid).toBe(false);
      expect(validateStopPrice(99, 100, "BUY", "TP").valid).toBe(false);
    });

    it("should validate Take Profit relative to mark price for SHORT (SELL)", () => {
      // mark = 100, tolerance = 0.001 -> mark * (1 - tolerance) = 99.9
      // TP price < 99.9 is valid
      expect(validateStopPrice(95, 100, "SELL", "TP").valid).toBe(true);
      expect(validateStopPrice(99.8, 100, "SELL", "TP").valid).toBe(true);
      expect(validateStopPrice(100, 100, "SELL", "TP").valid).toBe(false);
      expect(validateStopPrice(101, 100, "SELL", "TP").valid).toBe(false);
    });
  });

  describe("placeFuturesOrderWithRisk", () => {
    it("should reject with error when rounded quantity is 0 or less than minQty", async () => {
      const mockService = makeMockBinanceService();
      
      // Rounded qty is 0
      const paramsZero = {
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        quantity: 0.0002, // rounds to 0 under precision 3
        price: 65000.0,
      };

      await expect(placeFuturesOrderWithRisk(mockService, paramsZero)).rejects.toThrow(
        "Order quantity after rounding is 0. Quantity must be greater than 0"
      );
      expect(mockService.placeFuturesOrder).not.toHaveBeenCalled();


      const mockServiceWithLargeMin = makeMockBinanceService({
        getFuturesExchangeInfo: vi.fn().mockResolvedValue({
          symbols: [
            {
              symbol: "BTCUSDT",
              quantityPrecision: 3,
              pricePrecision: 2,
              filters: [
                { filterType: "LOT_SIZE", minQty: "0.05", stepSize: "0.001" },
              ],
            },
          ],
        }),
      });

      const paramsLowQty = {
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        quantity: 0.02, // rounds to 0.020, which is < minQty (0.05)
        price: 65000.0,
      };

      await expect(placeFuturesOrderWithRisk(mockServiceWithLargeMin, paramsLowQty)).rejects.toThrow(
        "Order quantity 0.02 is less than minimum 0.05 for BTCUSDT"
      );
    });

    it("should validate MIN_NOTIONAL and reject if quantity * price is too low", async () => {
      const mockService = makeMockBinanceService();

      // LIMIT order notional = 0.001 * 1000 = 1.0 < minNotional (5.0)
      const paramsLowNotionalLimit = {
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        quantity: 0.001,
        price: 1000.0,
      };

      await expect(placeFuturesOrderWithRisk(mockService, paramsLowNotionalLimit)).rejects.toThrow(
        "Order notional value 1.00 is below minimum 5 for BTCUSDT"
      );

      // MARKET order fetches mark price (65000) inside
      // Let's mock getFuturesMarkPrice to return 1000
      const mockLowMarkPriceService = makeMockBinanceService({
        getFuturesMarkPrice: vi.fn().mockResolvedValue(1000.0),
      });

      const paramsLowNotionalMarket = {
        symbol: "BTCUSDT",
        side: "BUY",
        type: "MARKET",
        quantity: 0.001, // notional = 0.001 * 1000 = 1.0 < 5.0
      };

      await expect(placeFuturesOrderWithRisk(mockLowMarkPriceService, paramsLowNotionalMarket)).rejects.toThrow(
        "Order notional value 1.00 is below minimum 5 for BTCUSDT"
      );
      expect(mockLowMarkPriceService.getFuturesMarkPrice).toHaveBeenCalledWith("BTCUSDT");
    });

    it("should handle leverage changes, swallowing 'No need to change' errors but throwing on hard failure", async () => {
      // Swallows "No need to change"
      const mockSwallowService = makeMockBinanceService({
        changeFuturesLeverage: vi.fn().mockRejectedValue(new Error("No need to change")),
      });

      const params = {
        symbol: "BTCUSDT",
        side: "BUY",
        type: "MARKET",
        quantity: 0.1,
        leverage: 10,
      };

      const result = await placeFuturesOrderWithRisk(mockSwallowService, params);
      expect(result.order).toBeDefined();
      expect(mockSwallowService.placeFuturesOrder).toHaveBeenCalled();

      // Throws on hard error
      const mockFailService = makeMockBinanceService({
        changeFuturesLeverage: vi.fn().mockRejectedValue(new Error("exceeds maximum leverage")),
      });

      await expect(placeFuturesOrderWithRisk(mockFailService, params)).rejects.toThrow(
        "Cannot set 10x leverage for BTCUSDT: exceeds maximum leverage."
      );
      expect(mockFailService.placeFuturesOrder).not.toHaveBeenCalled();
    });

    it("should route main order to placeFuturesOrder for LIMIT/MARKET, and placeFuturesAlgoOrder for conditionals", async () => {
      const mockService = makeMockBinanceService();

      // LIMIT -> placeFuturesOrder
      const paramsLimit = {
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        quantity: 0.1,
        price: 60000.0,
      };
      await placeFuturesOrderWithRisk(mockService, paramsLimit);
      expect(mockService.placeFuturesOrder).toHaveBeenCalledWith(
        expect.objectContaining({ type: "LIMIT", quantity: 0.1, price: 60000.0 })
      );

      // STOP_MARKET -> placeFuturesAlgoOrder
      const paramsStop = {
        symbol: "BTCUSDT",
        side: "BUY",
        type: "STOP_MARKET",
        quantity: 0.1,
        stopPrice: 60000.0,
        price: 60000.0, // Satisfy notional validation
      };
      await placeFuturesOrderWithRisk(mockService, paramsStop);
      expect(mockService.placeFuturesAlgoOrder).toHaveBeenCalledWith(
        expect.objectContaining({ type: "STOP_MARKET", quantity: 0.1, triggerPrice: 60000.0 })
      );
    });

    it("should place companion Stop Loss and Take Profit orders on the opposite side", async () => {
      const mockService = makeMockBinanceService();

      const params = {
        symbol: "BTCUSDT",
        side: "BUY", // entry side is BUY
        type: "LIMIT",
        quantity: 0.1,
        price: 65000.0,
        stopLoss: 64000.0,
        takeProfit: 66000.0,
      };

      await placeFuturesOrderWithRisk(mockService, params);

      // LIMIT entries leave existing protection alone (TA-013): the new SL/TP are
      // quantity-based for this order only, and the limit may never fill.
      expect(mockService.cancelFuturesSlTpOrders).not.toHaveBeenCalled();

      // Verify SL placement on opposite side (SELL)
      expect(mockService.placeFuturesAlgoOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          symbol: "BTCUSDT",
          side: "SELL",
          type: "STOP_MARKET",
          triggerPrice: 64000.0,
        })
      );

      // Verify TP placement on opposite side (SELL)
      expect(mockService.placeFuturesAlgoOrder).toHaveBeenCalledWith(
        expect.objectContaining({
          symbol: "BTCUSDT",
          side: "SELL",
          type: "TAKE_PROFIT_MARKET",
          triggerPrice: 66000.0,
        })
      );
    });

    it("should use quantity-based reduceOnly for LIMIT entries and closePosition=true for non-LIMIT entries", async () => {
      const mockService = makeMockBinanceService();

      // LIMIT entry -> SL/TP have quantity and reduceOnly
      const paramsLimit = {
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        quantity: 0.1,
        price: 65000.0,
        stopLoss: 64000.0,
      };
      await placeFuturesOrderWithRisk(mockService, paramsLimit);
      expect(mockService.placeFuturesAlgoOrder).toHaveBeenLastCalledWith(
        expect.objectContaining({
          quantity: 0.1,
          reduceOnly: true,
          closePosition: undefined,
        })
      );

      // MARKET entry -> SL/TP have closePosition: true, no quantity or reduceOnly
      const paramsMarket = {
        symbol: "BTCUSDT",
        side: "BUY",
        type: "MARKET",
        quantity: 0.1,
        stopLoss: 64000.0,
      };
      await placeFuturesOrderWithRisk(mockService, paramsMarket);
      expect(mockService.placeFuturesAlgoOrder).toHaveBeenLastCalledWith(
        expect.objectContaining({
          closePosition: true,
          quantity: undefined,
          reduceOnly: undefined,
        })
      );
    });

    it("should capture and return SL/TP placement errors while main order succeeds", async () => {
      // Mock placeFuturesAlgoOrder to reject for Stop Loss, but main order succeeds
      const mockService = makeMockBinanceService();
      mockService.placeFuturesAlgoOrder = vi.fn().mockRejectedValue(new Error("TP/SL error placement"));

      const params = {
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        quantity: 0.1,
        price: 65000.0,
        stopLoss: 64000.0,
        takeProfit: 66000.0,
      };

      const result = await placeFuturesOrderWithRisk(mockService, params);

      // Main order placed successfully
      expect(result.order).toEqual({ orderId: "main-order-123", status: "NEW" });
      
      // slError and tpError populated
      expect(result.slError).toBe("TP/SL error placement");
      expect(result.tpError).toBe("TP/SL error placement");
    });

    it("should return roundedQuantity reflecting lot size precision and step snapping", async () => {
      const mockService = makeMockBinanceService();

      const params = {
        symbol: "BTCUSDT",
        side: "BUY",
        type: "LIMIT",
        quantity: 0.12389, // should round to 0.124 for BTCUSDT (qty precision = 3, stepSize = 0.001)
        price: 65000.0,
      };

      const result = await placeFuturesOrderWithRisk(mockService, params);
      expect(result.roundedQuantity).toBe(0.124);
    });

    // Regression for TA-011: SL/TP retry after a MARKET entry sends closePosition with no
    // quantity. It used to crash in roundToPrecision(undefined) with a 500.
    it("places a closePosition STOP_MARKET without a quantity (SL retry path)", async () => {
      const mockService = makeMockBinanceService();
      const result = await placeFuturesOrderWithRisk(mockService, {
        symbol: "BTCUSDT",
        side: "SELL",
        type: "STOP_MARKET",
        stopPrice: 60000.123,
        closePosition: true,
      });

      expect(mockService.placeFuturesAlgoOrder).toHaveBeenCalledTimes(1);
      const algoParams = vi.mocked(mockService.placeFuturesAlgoOrder).mock.calls[0][0];
      expect(algoParams).toMatchObject({
        symbol: "BTCUSDT",
        side: "SELL",
        type: "STOP_MARKET",
        triggerPrice: 60000.12,
        closePosition: true,
      });
      expect(algoParams.quantity).toBeUndefined();
      expect(mockService.placeFuturesOrder).not.toHaveBeenCalled();
      expect(mockService.cancelFuturesSlTpOrders).not.toHaveBeenCalled();
      expect(result.slError).toBeNull();
    });

    it("rejects closePosition on non-conditional order types", async () => {
      const mockService = makeMockBinanceService();
      await expect(
        placeFuturesOrderWithRisk(mockService, {
          symbol: "BTCUSDT", side: "SELL", type: "MARKET", closePosition: true,
        }),
      ).rejects.toThrow(/closePosition is only supported/);
      expect(mockService.placeFuturesOrder).not.toHaveBeenCalled();
    });

    it("rejects closePosition without a stopPrice", async () => {
      const mockService = makeMockBinanceService();
      await expect(
        placeFuturesOrderWithRisk(mockService, {
          symbol: "BTCUSDT", side: "SELL", type: "STOP_MARKET", closePosition: true,
        }),
      ).rejects.toThrow(/requires a stopPrice/);
      expect(mockService.placeFuturesAlgoOrder).not.toHaveBeenCalled();
    });
  });

  // --- TA-013: SL/TP validation and replacement ---------------------------------------
  describe("SL/TP safety (TA-013)", () => {
    it("rejects the whole order before placing the entry when the SL is on the wrong side of mark", async () => {
      const mockService = makeMockBinanceService(); // mark 65000
      await expect(
        placeFuturesOrderWithRisk(mockService, {
          symbol: "BTCUSDT", side: "BUY", type: "MARKET", quantity: 0.1, stopLoss: 66000,
        }),
      ).rejects.toThrow(/Stop Loss \(66000\) must be below current price \(65000\).*Order not placed/);
      expect(mockService.placeFuturesOrder).not.toHaveBeenCalled();
      expect(mockService.cancelFuturesSlTpOrders).not.toHaveBeenCalled();
      expect(mockService.placeFuturesAlgoOrder).not.toHaveBeenCalled();
    });

    it("rejects a LIMIT whose SL is valid vs mark but on the wrong side of the limit price", async () => {
      const mockService = makeMockBinanceService(); // mark 65000
      await expect(
        placeFuturesOrderWithRisk(mockService, {
          symbol: "BTCUSDT", side: "BUY", type: "LIMIT", quantity: 0.1, price: 60000, stopLoss: 62000,
        }),
      ).rejects.toThrow(/must be below limit price \(60000\)/);
      expect(mockService.placeFuturesOrder).not.toHaveBeenCalled();
    });

    it("for MARKET entries replaces only the existing closePosition order of the kind being placed", async () => {
      const mockService = makeMockBinanceService();
      await placeFuturesOrderWithRisk(mockService, {
        symbol: "BTCUSDT", side: "BUY", type: "MARKET", quantity: 0.1, stopLoss: 64000,
      });

      // Only the SL kind is replaced: an existing TP must survive an SL-only order.
      expect(mockService.cancelFuturesSlTpOrders).toHaveBeenCalledTimes(1);
      expect(mockService.cancelFuturesSlTpOrders).toHaveBeenCalledWith("BTCUSDT", "SELL", {
        types: ["STOP_MARKET"],
        closePositionOnly: true,
      });
      // Entry is placed before any cancel/replace happens
      const entryOrder = vi.mocked(mockService.placeFuturesOrder).mock.invocationCallOrder[0];
      const cancelOrder = vi.mocked(mockService.cancelFuturesSlTpOrders).mock.invocationCallOrder[0];
      expect(entryOrder).toBeLessThan(cancelOrder);
    });
  });

  describe("BinanceFuturesService SL/TP lookup (TA-013)", () => {
    const stubService = (openOrders: unknown[], algoOrders: unknown[]) => ({
      getFuturesOpenOrders: vi.fn().mockResolvedValue(openOrders),
      getFuturesOpenAlgoOrders: vi.fn().mockResolvedValue(algoOrders),
      cancelFuturesOrder: vi.fn().mockResolvedValue({}),
      cancelFuturesAlgoOrder: vi.fn().mockResolvedValue({}),
      getFuturesSlTpOrders: BinanceFuturesService.prototype.getFuturesSlTpOrders,
    });

    it("finds algo SL/TPs by orderType (algo orders have no `type` field)", async () => {
      const svc = stubService([], [
        { algoId: 7, symbol: "BTCUSDT", orderType: "STOP_MARKET", side: "SELL", triggerPrice: "60000", closePosition: true },
        { algoId: 8, symbol: "BTCUSDT", orderType: "TAKE_PROFIT_MARKET", side: "SELL", triggerPrice: "70000", closePosition: true },
        { algoId: 9, symbol: "BTCUSDT", orderType: "TRAILING_STOP_MARKET", side: "SELL", triggerPrice: "1" },
      ]);
      const found = await BinanceFuturesService.prototype.getFuturesSlTpOrders.call(svc, "BTCUSDT");
      expect(found.map((o) => [o.orderId, o.type, o.isAlgo, o.closePosition])).toEqual([
        [7, "STOP_MARKET", true, true],
        [8, "TAKE_PROFIT_MARKET", true, true],
      ]);
    });

    it("cancels only matching closePosition stops, never stop entries or quantity-based stops", async () => {
      const svc = stubService(
        [
          // a user's STOP_MARKET *entry* order (not reduce-only / closePosition)
          { orderId: 1, symbol: "BTCUSDT", type: "STOP_MARKET", side: "SELL", stopPrice: "59000" },
          // quantity-based protection from an earlier LIMIT entry
          { orderId: 2, symbol: "BTCUSDT", type: "STOP_MARKET", side: "SELL", stopPrice: "61000", reduceOnly: true },
        ],
        [
          { algoId: 3, symbol: "BTCUSDT", orderType: "STOP_MARKET", side: "SELL", triggerPrice: "60000", closePosition: true },
          { algoId: 4, symbol: "BTCUSDT", orderType: "TAKE_PROFIT_MARKET", side: "SELL", triggerPrice: "70000", closePosition: true },
        ],
      );
      const results = await BinanceFuturesService.prototype.cancelFuturesSlTpOrders.call(
        svc, "BTCUSDT", "SELL", { types: ["STOP_MARKET"], closePositionOnly: true },
      );
      expect(results.map((r) => r.orderId)).toEqual([3]);
      expect(svc.cancelFuturesAlgoOrder).toHaveBeenCalledWith("BTCUSDT", 3);
      expect(svc.cancelFuturesOrder).not.toHaveBeenCalled();
    });
  });

  // TA-035: a dust position below MIN_NOTIONAL must still be closable with a reduce-only order
  describe("reduce-only closes (TA-035)", () => {
    it("skips the MIN_NOTIONAL check for reduce-only orders", async () => {
      const mockService = makeMockBinanceService({ getFuturesMarkPrice: vi.fn().mockResolvedValue(1000) });
      // 0.001 BTC @ 1000 = 1 USDT < 5 USDT minimum
      await placeFuturesOrderWithRisk(mockService, {
        symbol: "BTCUSDT", side: "SELL", type: "MARKET", quantity: 0.001, reduceOnly: true,
      });
      expect(mockService.placeFuturesOrder).toHaveBeenCalledWith(
        expect.objectContaining({ quantity: 0.001, reduceOnly: true }),
      );
    });

    it("still enforces MIN_NOTIONAL for opening orders", async () => {
      const mockService = makeMockBinanceService({ getFuturesMarkPrice: vi.fn().mockResolvedValue(1000) });
      await expect(
        placeFuturesOrderWithRisk(mockService, { symbol: "BTCUSDT", side: "SELL", type: "MARKET", quantity: 0.001 }),
      ).rejects.toThrow(/below minimum/);
    });
  });
});
