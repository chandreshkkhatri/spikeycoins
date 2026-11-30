import { Request, Response, NextFunction } from "express";
import crypto from "crypto";
import { IAccount, getAccountById } from "../models/account";
import { demoAccountService } from "./demo-account-service";
import { IUser } from "../models/user";
import RefreshToken from "../models/refresh-token";
import { isEventStreamRequest, requiredSecret } from "./secrets";

// JWT implementation without external dependencies.
// No committed fallback in production: a known secret lets anyone forge tokens (TA-072).
const JWT_SECRET = requiredSecret("JWT_SECRET", "spikey-coins-jwt-secret-change-in-production");
const JWT_EXPIRY_SECONDS = 30 * 60; // 30 minutes

export interface JWTPayload {
  userId: string;
  email: string;
  iat: number;
  exp: number;
}

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
  };
  account?: IAccount;
}

// Simple base64url encoding/decoding
function base64urlEncode(str: string): string {
  return Buffer.from(str)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

function base64urlDecode(str: string): string {
  str = str.replace(/-/g, "+").replace(/_/g, "/");
  while (str.length % 4) str += "=";
  return Buffer.from(str, "base64").toString();
}

// Create HMAC signature
function sign(payload: string): string {
  return crypto
    .createHmac("sha256", JWT_SECRET)
    .update(payload)
    .digest("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=/g, "");
}

// Generate JWT token
export function generateToken(userId: string, email: string): string {
  const header = { alg: "HS256", typ: "JWT" };
  const now = Math.floor(Date.now() / 1000);
  const payload: JWTPayload = {
    userId,
    email,
    iat: now,
    exp: now + JWT_EXPIRY_SECONDS,
  };

  const headerEncoded = base64urlEncode(JSON.stringify(header));
  const payloadEncoded = base64urlEncode(JSON.stringify(payload));
  const signature = sign(`${headerEncoded}.${payloadEncoded}`);

  return `${headerEncoded}.${payloadEncoded}.${signature}`;
}

// Generate refresh token (random string)
export function generateRefreshToken(): string {
  return crypto.randomBytes(64).toString("hex");
}

// Verify JWT token
export function verifyToken(token: string): JWTPayload | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;

    const [headerEncoded, payloadEncoded, signature] = parts;
    
    // Verify signature in constant time so response timing doesn't leak how many leading
    // characters of a forged signature were correct (TA-072).
    const expected = Buffer.from(sign(`${headerEncoded}.${payloadEncoded}`));
    const actual = Buffer.from(signature);
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;

    // Decode and parse payload
    const payload: JWTPayload = JSON.parse(base64urlDecode(payloadEncoded));

    // Check expiration
    const now = Math.floor(Date.now() / 1000);
    if (payload.exp < now) return null;

    return payload;
  } catch {
    return null;
  }
}

// Auth middleware - requires valid JWT (Bearer header; ?token= is accepted only on SSE requests)
export function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const authHeader = req.headers.authorization;
  let token: string | null = null;

  if (authHeader && authHeader.startsWith("Bearer ")) {
    token = authHeader.substring(7);
  } else if (
    // ?token= only for EventSource (SSE), which can't send headers; see isEventStreamRequest
    isEventStreamRequest(req.headers.accept) &&
    typeof req.query.token === "string" &&
    req.query.token
  ) {
    token = req.query.token;
  }

  if (!token) {
    res.status(401).json({ error: "No token provided" });
    return;
  }

  const payload = verifyToken(token);

  if (!payload) {
    res.status(401).json({ error: "Invalid or expired token" });
    return;
  }

  req.user = {
    id: payload.userId,
    email: payload.email,
  };

  next();
}

// Optional auth middleware - attaches user if valid token exists (header or query)
export function optionalAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const authHeader = req.headers.authorization;
  let token: string | null = null;

  if (authHeader && authHeader.startsWith("Bearer ")) {
    token = authHeader.substring(7);
  } else if (
    // ?token= only for EventSource (SSE), which can't send headers; see isEventStreamRequest
    isEventStreamRequest(req.headers.accept) &&
    typeof req.query.token === "string" &&
    req.query.token
  ) {
    token = req.query.token;
  }

  if (token) {
    const payload = verifyToken(token);

    if (payload) {
      req.user = {
        id: payload.userId,
        email: payload.email,
      };
    }
  }

  next();
}

// Get refresh token expiry (30 days)
export function getRefreshTokenExpiry(): Date {
  return new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
}

// Middleware to verify account access and ownership
export async function requireAccountAccess(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const accountId = (req.query.accountId || req.body?.accountId || req.params.accountId || req.params.id) as string;

    if (!accountId) {
      res.status(400).json({ error: "accountId is required" });
      return;
    }

    if (demoAccountService.isDemoAccountId(accountId)) {
      const demoAccount = demoAccountService.getDemoAccount(true);
      if (!demoAccount) {
        res.status(500).json({ error: "Demo account not configured" });
        return;
      }
      req.account = demoAccount;
      return next();
    }

    const account = await getAccountById(accountId);
    if (!account) {
      res.status(404).json({ error: "Account not found" });
      return;
    }

    // Verify ownership: req.user must exist (from requireAuth) and match the account's userId
    if (!req.user || account.userId !== req.user.id) {
      res.status(403).json({ error: "Access denied: Account does not belong to this user" });
      return;
    }

    req.account = account;
    next();
  } catch (error) {
    next(error);
  }
}

export { JWT_EXPIRY_SECONDS };

export async function issueSession(user: IUser): Promise<{ accessToken: string; refreshToken: string }> {
  const accessToken = generateToken(user._id ? user._id.toString() : "", user.email);
  const refreshToken = generateRefreshToken();

  await RefreshToken.create({
    userId: user._id,
    token: refreshToken,
    expiresAt: getRefreshTokenExpiry(),
  });

  return { accessToken, refreshToken };
}
