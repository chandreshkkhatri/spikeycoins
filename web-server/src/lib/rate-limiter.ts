import type { NextFunction, Request, RequestHandler, Response } from "express";
import type { AuthenticatedRequest } from "./auth-middleware";

export interface RateLimitOptions {
  /** Time window in milliseconds. */
  windowMs: number;
  /** Maximum requests allowed per key within `windowMs`. */
  maxRequests: number;
  /** Optional custom key extractor; defaults to authenticated `user.id`, then IP. */
  keyGenerator?: (req: Request) => string;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const PRUNE_THRESHOLD = 1000;

/**
 * In-memory fixed-window rate limiter keyed per user (or IP fallback).
 */
export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  const { windowMs, maxRequests, keyGenerator } = options;
  const buckets = new Map<string, Bucket>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const authReq = req as AuthenticatedRequest;
    const key = keyGenerator
      ? keyGenerator(req)
      : authReq.user?.id || req.ip || "anonymous";

    let bucket = buckets.get(key);
    if (!bucket || now >= bucket.resetAt) {
      if (buckets.size >= PRUNE_THRESHOLD) {
        for (const [k, b] of buckets) {
          if (now >= b.resetAt) buckets.delete(k);
        }
      }
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;

    res.setHeader("X-RateLimit-Limit", String(maxRequests));
    res.setHeader(
      "X-RateLimit-Remaining",
      String(Math.max(0, maxRequests - bucket.count)),
    );
    res.setHeader("X-RateLimit-Reset", String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > maxRequests) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfter));
      res
        .status(429)
        .json({ error: "Too many requests, please try again later." });
      return;
    }

    next();
  };
}
