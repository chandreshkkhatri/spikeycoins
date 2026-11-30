import { BinanceService } from "./binance-service";

/**
 * Helper to round to precision with stepSize awareness
 */
export function roundToPrecision(
  value: number,
  precision: number,
  stepSizeVal: number = 0
): number {
  let rounded = parseFloat(value.toFixed(precision));

  if (stepSizeVal > 0) {
    const stepPrecision =
      stepSizeVal.toString().split(".")[1]?.length || 0;
    const maxPrecision = Math.max(precision, stepPrecision);
    rounded = parseFloat(
      (Math.round(rounded / stepSizeVal) * stepSizeVal).toFixed(
        maxPrecision
      )
    );
  }

  return rounded;
}

/**
 * Validate stop loss / take profit prices relative to current mark price
 */
export function validateStopPrice(
  stopPrice: number,
  markPrice: number,
  side: "BUY" | "SELL",
  orderType: "SL" | "TP",
  referenceLabel: string = "current",
): { valid: boolean; error?: string } {
  const isLong = side === "BUY";
  const tolerance = 0.001;

  if (orderType === "SL") {
    if (isLong && stopPrice >= markPrice * (1 - tolerance)) {
      return {
        valid: false,
        error: `Stop Loss (${stopPrice}) must be below ${referenceLabel} price (${markPrice}) for LONG positions`,
      };
    }
    if (!isLong && stopPrice <= markPrice * (1 + tolerance)) {
      return {
        valid: false,
        error: `Stop Loss (${stopPrice}) must be above ${referenceLabel} price (${markPrice}) for SHORT positions`,
      };
    }
  } else {
    if (isLong && stopPrice <= markPrice * (1 + tolerance)) {
      return {
        valid: false,
        error: `Take Profit (${stopPrice}) must be above ${referenceLabel} price (${markPrice}) for LONG positions`,
      };
    }
    if (!isLong && stopPrice >= markPrice * (1 - tolerance)) {
      return {
        valid: false,
        error: `Take Profit (${stopPrice}) must be below ${referenceLabel} price (${markPrice}) for SHORT positions`,
      };
    }
  }
  return { valid: true };
}

/**
 * Retry helper for placing SL/TP algo orders
 */
async function placeSLTPWithRetry(
  binanceService: BinanceService,
  orderParams: Record<string, unknown>,
  orderType: string,
  maxRetries: number = 3,
  delayMs: number = 500,
): Promise<{ success: boolean; error?: string }> {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const algoParams = {
        symbol: orderParams.symbol as string,
        side: orderParams.side as "BUY" | "SELL",
        type: orderParams.type as
          | "STOP"
          | "TAKE_PROFIT"
          | "STOP_MARKET"
          | "TAKE_PROFIT_MARKET"
          | "TRAILING_STOP_MARKET",
        triggerPrice: orderParams.stopPrice as number,
        quantity: orderParams.quantity as number | undefined,
        reduceOnly: orderParams.reduceOnly as boolean | undefined,
        closePosition: orderParams.closePosition as boolean | undefined,
      };

      await binanceService.placeFuturesAlgoOrder(algoParams);
      return { success: true };
    } catch (err: unknown) {
      const errorMessage =
        err instanceof Error ? err.message : "Unknown error";
      console.warn(
        `${orderType} order attempt ${attempt}/${maxRetries} failed:`,
        errorMessage,
      );

      if (attempt === maxRetries) {
        return { success: false, error: errorMessage };
      }

      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return { success: false, error: "Max retries exceeded" };
}

/**
 * Orchestrator: places futures order with risk settings (leverage, stop loss, take profit)
 */
export async function placeFuturesOrderWithRisk(
  binanceService: BinanceService,
  orderParams: any,
): Promise<{ order: any; slError: string | null; tpError: string | null; roundedQuantity: number }> {
  const {
    leverage,
    stopLoss,
    takeProfit,
    reduceOnly,
    ...binanceOrderParams
  } = orderParams;

  // Fetch exchange info to get precision and filters
  let quantityPrecision = 0;
  let pricePrecision = 2;
  let stepSize = 0;
  let minQty = 0;
  let minNotional = 0;
  try {
    const exchangeInfo = await binanceService.getFuturesExchangeInfo();
    const symbolInfo = exchangeInfo.symbols?.find(
      (s: any) => s.symbol === orderParams.symbol,
    );
    if (symbolInfo) {
      quantityPrecision = symbolInfo.quantityPrecision || 0;
      pricePrecision = symbolInfo.pricePrecision || 2;

      // Extract LOT_SIZE filter
      const lotSizeFilter = symbolInfo.filters?.find(
        (f: any) => f.filterType === "LOT_SIZE",
      );
      if (lotSizeFilter) {
        minQty = parseFloat(lotSizeFilter.minQty || "0");
        stepSize = parseFloat(lotSizeFilter.stepSize || "0");
      }

      // Extract MIN_NOTIONAL filter
      const minNotionalFilter = symbolInfo.filters?.find(
        (f: any) => f.filterType === "MIN_NOTIONAL",
      );
      if (minNotionalFilter) {
        minNotional = parseFloat(minNotionalFilter.notional || minNotionalFilter.minNotional || "0");
      }
    }
  } catch (infoError) {
    console.warn(
      "Could not fetch exchange info for precision:",
      infoError,
    );
  }

  // Set leverage if provided
  if (leverage && leverage > 0) {
    try {
      await binanceService.changeFuturesLeverage(
        orderParams.symbol,
        leverage,
      );
    } catch (leverageError: any) {
      const msg = leverageError.message || "";
      if (msg.includes("No need to change")) {
        // Already at the requested leverage — proceed normally
      } else if (
        msg.includes("not valid") ||
        msg.includes("exceeds maximum")
      ) {
        throw new Error(
          `Cannot set ${leverage}x leverage for ${orderParams.symbol}: ${msg}. ` +
            `Please check the maximum allowed leverage for this symbol on Binance.`,
        );
      } else {
        console.warn("Failed to set leverage:", msg);
      }
    }
  }

  // closePosition conditional orders (e.g. SL/TP retry after a MARKET entry) close the
  // whole position and must NOT carry a quantity — Binance rejects the combination.
  const isClosePosition = binanceOrderParams.closePosition === true;
  if (
    isClosePosition &&
    !["STOP_MARKET", "TAKE_PROFIT_MARKET"].includes(binanceOrderParams.type)
  ) {
    throw new Error(
      `closePosition is only supported for STOP_MARKET / TAKE_PROFIT_MARKET orders (got ${binanceOrderParams.type}).`,
    );
  }

  const roundedQuantity = isClosePosition
    ? 0
    : roundToPrecision(binanceOrderParams.quantity, quantityPrecision, stepSize);
  const roundedPrice = binanceOrderParams.price
    ? roundToPrecision(binanceOrderParams.price, pricePrecision)
    : undefined;
  const roundedStopPrice = binanceOrderParams.stopPrice
    ? roundToPrecision(binanceOrderParams.stopPrice, pricePrecision)
    : undefined;

  if (isClosePosition && !roundedStopPrice) {
    throw new Error(`${binanceOrderParams.type} with closePosition requires a stopPrice.`);
  }

  if (!isClosePosition) {
    if (roundedQuantity <= 0) {
      throw new Error(
        `Order quantity after rounding is ${roundedQuantity}. Quantity must be greater than 0. ` +
        `Try increasing the position size. Minimum quantity: ${minQty}`,
      );
    }

    if (minQty > 0 && roundedQuantity < minQty) {
      throw new Error(
        `Order quantity ${roundedQuantity} is less than minimum ${minQty} for ${orderParams.symbol}. ` +
        `Please increase the position size to at least ${minQty}.`,
      );
    }

    // Reduce-only orders are exempt from MIN_NOTIONAL on Binance ("-4164 ... unless you choose
    // reduce only"); checking them here made dust positions impossible to close (TA-035).
    if (minNotional > 0 && !reduceOnly) {
      let notionalPrice = roundedPrice || binanceOrderParams.price || 0;

      if (!notionalPrice && binanceOrderParams.type === "MARKET") {
        try {
          notionalPrice = await binanceService.getFuturesMarkPrice(
            orderParams.symbol,
          );
        } catch {
          throw new Error(
            `Cannot validate notional value for MARKET order: unable to fetch current price for ${orderParams.symbol}. ` +
              `Please try a LIMIT order instead or check your connection.`
          );
        }
      }

      if (notionalPrice <= 0) {
        throw new Error(
          `Invalid price (${notionalPrice}) for notional validation. Cannot place order for ${orderParams.symbol}.`
        );
      }

      const notional = roundedQuantity * notionalPrice;
      if (notional < minNotional) {
        throw new Error(
          `Order notional value ${notional.toFixed(2)} is below minimum ${minNotional} for ${
            orderParams.symbol
          }. ` +
            `Required quantity at current price: ${(minNotional / notionalPrice).toFixed(
              quantityPrecision
            )}`
        );
      }
    }
  }

  const cleanOrderParams: any = {
    symbol: binanceOrderParams.symbol,
    side: binanceOrderParams.side,
    type: binanceOrderParams.type,
    ...(isClosePosition ? {} : { quantity: roundedQuantity }),
  };

  if (binanceOrderParams.type === "LIMIT") {
    cleanOrderParams.price = roundedPrice;
    cleanOrderParams.timeInForce = "GTC";
  }

  if (
    ["STOP", "STOP_MARKET", "TAKE_PROFIT", "TAKE_PROFIT_MARKET"].includes(
      binanceOrderParams.type,
    )
  ) {
    if (roundedStopPrice) {
      cleanOrderParams.stopPrice = roundedStopPrice;
    } else {
      console.warn(
        `Type ${binanceOrderParams.type} requires stopPrice but it is missing.`,
      );
    }
  }

  if (reduceOnly) {
    cleanOrderParams.reduceOnly = true;
  }

  if (binanceOrderParams.closePosition) {
    cleanOrderParams.closePosition = true;
  }

  // --- Validate SL/TP BEFORE placing the entry (TA-013) -------------------------------
  // Previously the entry was placed first and an invalid SL only produced a warning, leaving
  // a live position with no stop. Reject the whole order instead. LIMIT entries are also
  // checked against their limit price: an SL that is valid vs mark but on the wrong side of
  // the limit price would fire as soon as the order fills.
  const isLimitOrder = orderParams.type === "LIMIT";
  const roundedSL = stopLoss && stopLoss > 0 ? roundToPrecision(stopLoss, pricePrecision) : null;
  const roundedTP = takeProfit && takeProfit > 0 ? roundToPrecision(takeProfit, pricePrecision) : null;

  let markPrice: number | null = null;
  if (roundedSL !== null || roundedTP !== null) {
    try {
      markPrice = await binanceService.getFuturesMarkPrice(orderParams.symbol);
      console.log(
        `[Orders/Place] Current mark price for ${orderParams.symbol}: ${markPrice}`,
      );
    } catch (priceErr) {
      // Without a mark price we can't pre-validate; Binance still rejects an SL/TP that would
      // trigger immediately, which surfaces as an sl_failed/tp_failed warning.
      console.warn("Could not fetch mark price for validation:", priceErr);
    }

    const references: Array<{ price: number; label: string }> = [];
    if (markPrice !== null) references.push({ price: markPrice, label: "current" });
    if (isLimitOrder && roundedPrice) references.push({ price: roundedPrice, label: "limit" });

    for (const ref of references) {
      for (const [kind, value] of [["SL", roundedSL], ["TP", roundedTP]] as const) {
        if (value === null) continue;
        const validation = validateStopPrice(value, ref.price, orderParams.side, kind, ref.label);
        if (!validation.valid) {
          throw new Error(`${validation.error}. Order not placed.`);
        }
      }
    }
  }

  console.log("Placing Binance futures order:", cleanOrderParams);

  const isConditionalOrder = [
    "STOP",
    "STOP_MARKET",
    "TAKE_PROFIT",
    "TAKE_PROFIT_MARKET",
    "TRAILING_STOP_MARKET",
  ].includes(cleanOrderParams.type);

  let order: any;
  if (isConditionalOrder) {
    const algoParams = {
      symbol: cleanOrderParams.symbol,
      side: cleanOrderParams.side,
      type: cleanOrderParams.type,
      triggerPrice: cleanOrderParams.stopPrice,
      quantity: cleanOrderParams.quantity,
      reduceOnly: cleanOrderParams.reduceOnly,
      closePosition: cleanOrderParams.closePosition,
    };
    console.log("Using Algo Order API:", algoParams);
    order = await binanceService.placeFuturesAlgoOrder(algoParams);
  } else {
    order = await binanceService.placeFuturesOrder(cleanOrderParams);
  }

  let slError: string | null = null;
  let tpError: string | null = null;

  // LIMIT entries get quantity-based reduce-only SL/TP sized to this order, and leave any
  // existing protection alone (the limit may never fill, and the existing position keeps its
  // own stops). Other entries use whole-position (closePosition) stops; Binance allows one per
  // direction, so the existing closePosition stop *of the same kind* is replaced, and only when
  // a new one of that kind was requested. Stop entry orders and quantity-based stops are never
  // touched (TA-013).
  const useQuantityBased = isLimitOrder;
  const slTpSide = orderParams.side === "BUY" ? "SELL" : "BUY";

  const placeProtectiveOrder = async (
    kind: "SL" | "TP",
    triggerPrice: number,
  ): Promise<string | null> => {
    const type = kind === "SL" ? "STOP_MARKET" : "TAKE_PROFIT_MARKET";
    const label = kind === "SL" ? "Stop Loss" : "Take Profit";

    if (!useQuantityBased) {
      try {
        const cancelResults = await binanceService.cancelFuturesSlTpOrders(
          orderParams.symbol,
          slTpSide,
          { types: [type], closePositionOnly: true },
        );
        if (cancelResults.length > 0) {
          console.log(
            `[Orders/Place] Replaced ${cancelResults.length} existing ${label} order(s) for ${orderParams.symbol}`,
          );
        }
      } catch (cancelErr) {
        console.warn(`Could not cancel existing ${label} orders:`, cancelErr);
      }
    }

    const params: Record<string, unknown> = {
      symbol: orderParams.symbol,
      side: slTpSide,
      type,
      stopPrice: triggerPrice,
    };
    if (useQuantityBased) {
      params.quantity = roundedQuantity;
      params.reduceOnly = true;
    } else {
      params.closePosition = true;
    }

    const result = await placeSLTPWithRetry(binanceService, params, label);
    return result.success ? null : result.error || "Unknown error";
  };

  if (roundedSL !== null) {
    slError = await placeProtectiveOrder("SL", roundedSL);
  }
  if (roundedTP !== null) {
    tpError = await placeProtectiveOrder("TP", roundedTP);
  }

  return {
    order,
    slError,
    tpError,
    roundedQuantity,
  };
}
