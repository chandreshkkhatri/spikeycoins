import { afterEach, describe, expect, it, vi } from "vitest";
import type { NextFunction, Response } from "express";
import { isEventStreamRequest, redactUrl, requiredSecret } from "./secrets";
import { AuthenticatedRequest, generateToken, requireAuth, verifyToken } from "./auth-middleware";

describe("requiredSecret (TA-072)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("refuses to fall back to a built-in secret in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SOME_SECRET", "");
    expect(() => requiredSecret("SOME_SECRET", "dev")).toThrow(/must be set in production/);
  });

  it("uses the configured value when present", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SOME_SECRET", "real-value");
    expect(requiredSecret("SOME_SECRET", "dev")).toBe("real-value");
  });

  it("uses the dev fallback outside production, with a warning", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("SOME_SECRET", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(requiredSecret("SOME_SECRET", "dev")).toBe("dev");
    expect(warn).toHaveBeenCalled();
  });
});

describe("redactUrl (TA-071)", () => {
  it.each([
    ["/api/journal/sync/stream?accountId=a&token=eyJ.abc.def", "/api/journal/sync/stream?accountId=a&token=[REDACTED]"],
    ["/x?token=abc#frag", "/x?token=[REDACTED]#frag"],
    ["/x?access_token=a&refresh_token=b&keep=1", "/x?access_token=[REDACTED]&refresh_token=[REDACTED]&keep=1"],
    ["/x?tokenish=1", "/x?tokenish=1"],
    ["/plain", "/plain"],
  ])("%s", (input, expected) => {
    expect(redactUrl(input)).toBe(expected);
  });
});

describe("JWT verification (TA-072)", () => {
  it("accepts a valid token and rejects any signature change, including length changes", () => {
    const token = generateToken("user-1", "u@example.com");
    expect(verifyToken(token)?.userId).toBe("user-1");

    const [h, p, sig] = token.split(".");
    const flipped = sig.slice(0, -1) + (sig.endsWith("A") ? "B" : "A");
    expect(verifyToken(`${h}.${p}.${flipped}`)).toBeNull();
    expect(verifyToken(`${h}.${p}.${sig}x`)).toBeNull();
    expect(verifyToken(`${h}.${p}.`)).toBeNull();
  });

  it("rejects a payload swapped under a valid signature", () => {
    const [h, , sig] = generateToken("user-1", "u@example.com").split(".");
    const [, otherPayload] = generateToken("admin", "a@example.com").split(".");
    expect(verifyToken(`${h}.${otherPayload}.${sig}`)).toBeNull();
  });
});

describe("requireAuth query tokens (TA-071)", () => {
  function run(headers: Record<string, string>, query: Record<string, string>) {
    const req = { headers, query } as unknown as AuthenticatedRequest;
    let status = 200;
    const res = {
      status(code: number) { status = code; return res; },
      json() { return res; },
    } as unknown as Response;
    const next = vi.fn() as unknown as NextFunction;
    requireAuth(req, res, next);
    return { status, next: next as unknown as ReturnType<typeof vi.fn>, req };
  }

  const token = generateToken("user-1", "u@example.com");

  it("ignores ?token= on normal API requests", () => {
    const { status, next } = run({ accept: "application/json" }, { token });
    expect(status).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it("accepts ?token= on EventSource (SSE) requests", () => {
    const { next, req } = run({ accept: "text/event-stream" }, { token });
    expect(next).toHaveBeenCalled();
    expect(req.user?.id).toBe("user-1");
  });

  it("still accepts the Authorization header everywhere", () => {
    const { next } = run({ authorization: `Bearer ${token}` }, {});
    expect(next).toHaveBeenCalled();
  });

  it("detects event-stream Accept headers", () => {
    expect(isEventStreamRequest("text/event-stream")).toBe(true);
    expect(isEventStreamRequest("text/event-stream, */*")).toBe(true);
    expect(isEventStreamRequest("application/json")).toBe(false);
    expect(isEventStreamRequest(undefined)).toBe(false);
  });
});
