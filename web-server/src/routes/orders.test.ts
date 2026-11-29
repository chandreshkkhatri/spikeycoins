import { afterEach, describe, expect, it, vi } from "vitest";
import { RequestHandler, Response } from "express";
import router from "./orders";
import { BrokerFactory } from "../lib/broker-factory";
import { AuthenticatedRequest } from "../lib/auth-middleware";
import { IAccount } from "../models/account";

interface RouteLayer {
  route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: RequestHandler }> };
}
interface Body {
  success?: boolean;
  error?: string;
}

function invokePlace(account: IAccount, body: Record<string, unknown>): Promise<{ status: number; body: Body }> {
  const route = (router.stack as RouteLayer[]).find(
    (l) => l.route?.path === "/place" && l.route.methods.post,
  )?.route;
  if (!route) throw new Error("Missing POST /place route");
  const handler = route.stack[route.stack.length - 1].handle;
  return new Promise((resolve, reject) => {
    let status = 200;
    const res = {
      status(code: number) { status = code; return res; },
      json(payload: Body) { resolve({ status, body: payload }); return res; },
    };
    const req = { body, account, user: { id: "u1" } } as unknown as AuthenticatedRequest;
    handler(req, res as unknown as Response, reject);
  });
}

describe("POST /orders/place on Binance spot accounts", () => {
  afterEach(() => vi.restoreAllMocks());

  const spotAccount = {
    _id: "acct-spot", userId: "u1", accountType: "binance", metadata: { tradingSegment: "spot" },
  } as unknown as IAccount;

  function stubClient() {
    const client = { placeSpotOrder: vi.fn().mockResolvedValue({ orderId: 1 }) };
    vi.spyOn(BrokerFactory, "getBinanceClient").mockReturnValue(
      client as unknown as ReturnType<typeof BrokerFactory.getBinanceClient>,
    );
    vi.spyOn(console, "log").mockImplementation(() => {});
    return client;
  }

  // TA-012: SL/TP used to be dropped silently while the response said success.
  it("rejects orders carrying a stop loss / take profit instead of silently dropping them", async () => {
    const client = stubClient();
    const { status, body } = await invokePlace(spotAccount, {
      accountId: "acct-spot", symbol: "BTCUSDT", side: "BUY", type: "MARKET", quantity: 0.01, stopLoss: 60000,
    });

    expect(status).toBe(400);
    expect(body.error).toMatch(/not supported for Binance spot/);
    expect(client.placeSpotOrder).not.toHaveBeenCalled();
  });

  it("still places plain spot orders", async () => {
    const client = stubClient();
    const { status, body } = await invokePlace(spotAccount, {
      accountId: "acct-spot", symbol: "BTCUSDT", side: "BUY", type: "MARKET", quantity: 0.01,
    });

    expect(status).toBe(200);
    expect(body.success).toBe(true);
    expect(client.placeSpotOrder).toHaveBeenCalledWith({
      symbol: "BTCUSDT", side: "BUY", type: "MARKET", quantity: 0.01,
    });
  });
});
