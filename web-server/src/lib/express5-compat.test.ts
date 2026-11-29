import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { defaultEmptyBody } from "./express-compat";
import { generateToken } from "./auth-middleware";
import { DEMO_ACCOUNT_ID, demoAccountService } from "./demo-account-service";
import { BrokerFactory } from "./broker-factory";
import ordersRouter from "../routes/orders";
import watchlistRouter from "../routes/watchlist";
import type { IAccount } from "../models/account";

/**
 * Runs real routers over HTTP on Express 5 with the same body-parser stack as server.ts,
 * to catch runtime differences type-checking can't (req.body default, route params, query
 * parsing, async error forwarding).
 */
describe("Express 5 runtime compatibility", () => {
  let server: Server;
  let base: string;
  const token = generateToken("user-1", "u@example.com");
  const cancelFuturesOrder = vi.fn().mockResolvedValue({ status: "CANCELED" });

  beforeAll(async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(demoAccountService, "getDemoAccount").mockReturnValue({
      _id: DEMO_ACCOUNT_ID, userId: "system", accountType: "binance", metadata: { tradingSegment: "usdm" },
    } as unknown as IAccount);
    vi.spyOn(BrokerFactory, "getBinanceClient").mockReturnValue({
      getFuturesOpenOrders: vi.fn().mockResolvedValue([{ orderId: 7, symbol: "BTCUSDT", type: "LIMIT" }]),
      getFuturesOpenAlgoOrders: vi.fn().mockResolvedValue([]),
      cancelFuturesOrder,
    } as unknown as ReturnType<typeof BrokerFactory.getBinanceClient>);

    const app = express();
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));
    app.use(defaultEmptyBody);
    app.use("/api/orders", ordersRouter);
    app.use("/api/watchlist", watchlistRouter);
    app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(500).json({ error: err.message });
    });
    await new Promise<void>((resolve) => { server = app.listen(0, resolve); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    vi.restoreAllMocks();
  });

  const auth = { Authorization: `Bearer ${token}` };

  it("serves a GET with query-string account access (no request body)", async () => {
    const res = await fetch(`${base}/api/orders?accountId=${encodeURIComponent(DEMO_ACCOUNT_ID)}`, { headers: auth });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data[0]).toMatchObject({ symbol: "BTCUSDT" });
  });

  it("passes named route params and a JSON body on DELETE", async () => {
    const res = await fetch(`${base}/api/orders/12345`, {
      method: "DELETE",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: DEMO_ACCOUNT_ID, symbol: "BTCUSDT" }),
    });
    expect(res.status).toBe(200);
    expect(cancelFuturesOrder).toHaveBeenCalledWith("BTCUSDT", 12345);
  });

  it("answers a POST without a JSON body with a 400, not a TypeError 500", async () => {
    const res = await fetch(`${base}/api/watchlist`, { method: "POST", headers: auth });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/required/);
  });

  it("rejects unauthenticated requests", async () => {
    const res = await fetch(`${base}/api/orders?accountId=x`);
    expect(res.status).toBe(401);
  });
});
