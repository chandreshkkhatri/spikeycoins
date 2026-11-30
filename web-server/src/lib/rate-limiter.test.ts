import { afterEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import { createRateLimiter } from "./rate-limiter";

function createMockRes() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let jsonBody: unknown = null;

  const res = {
    setHeader(name: string, value: string) {
      headers[name] = value;
      return res;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(body: unknown) {
      jsonBody = body;
      return res;
    },
  };

  return {
    res: res as unknown as Response,
    getStatus: () => statusCode,
    getBody: () => jsonBody,
    headers,
  };
}

describe("createRateLimiter (BG-044)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("allows requests up to maxRequests and blocks excess per user with 429", () => {
    const limiter = createRateLimiter({ windowMs: 60_000, maxRequests: 2 });
    const reqUserA = { user: { id: "user-a", email: "a@test.com" }, ip: "1.1.1.1" } as unknown as Request;
    const reqUserB = { user: { id: "user-b", email: "b@test.com" }, ip: "1.1.1.1" } as unknown as Request;

    // User A: 2 allowed, 3rd blocked
    for (let i = 0; i < 2; i++) {
      const next = vi.fn();
      const mock = createMockRes();
      limiter(reqUserA, mock.res, next);
      expect(next).toHaveBeenCalledTimes(1);
    }

    const blockedNext = vi.fn();
    const blockedMock = createMockRes();
    limiter(reqUserA, blockedMock.res, blockedNext);
    expect(blockedNext).not.toHaveBeenCalled();
    expect(blockedMock.getStatus()).toBe(429);
    expect(blockedMock.headers["Retry-After"]).toBeDefined();
    expect(blockedMock.headers["X-RateLimit-Remaining"]).toBe("0");

    // User B (same IP, different user.id) has an independent quota
    const userBNext = vi.fn();
    const userBMock = createMockRes();
    limiter(reqUserB, userBMock.res, userBNext);
    expect(userBNext).toHaveBeenCalledTimes(1);
    expect(userBMock.headers["X-RateLimit-Remaining"]).toBe("1");
  });

  it("resets the quota after the window expires", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-30T10:00:00Z"));

    const limiter = createRateLimiter({ windowMs: 10_000, maxRequests: 1 });
    const req = { user: { id: "user-a", email: "a@test.com" } } as unknown as Request;

    const next1 = vi.fn();
    limiter(req, createMockRes().res, next1);
    expect(next1).toHaveBeenCalledTimes(1);

    const next2 = vi.fn();
    const mock2 = createMockRes();
    limiter(req, mock2.res, next2);
    expect(next2).not.toHaveBeenCalled();
    expect(mock2.getStatus()).toBe(429);

    vi.advanceTimersByTime(10_001);

    const next3 = vi.fn();
    limiter(req, createMockRes().res, next3);
    expect(next3).toHaveBeenCalledTimes(1);
  });
});
