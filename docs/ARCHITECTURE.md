# Spikey Coins — System Architecture

This document describes the high-level design of Spikey Coins: the multi-broker trading platform unifying Upstox and Binance into a single dashboard.

---

## System Overview

```
┌─────────────────────────────────────────────────────────────┐
│                   Frontend (Next.js 16 + React 19)          │
│  Dashboard | Watchlists | Trading | Orders | Journal | Charts│
├─────────────────────────────────────────────────────────────┤
│  Centralized API Client (axios) + Context State Management  │
│  Auth | Account Selection | Live Price Streams | Orders     │
└─────────────────┬───────────────────────────────────────────┘
                  │ /api (proxied or NEXT_PUBLIC_API_URL)
                  ▼
┌─────────────────────────────────────────────────────────────┐
│              Backend (Express 5 + Node.js 24)               │
│  ┌─────────────────────────────────────────────────────────┤
│  │ API Routes (20 modules): accounts, trading, orders,     │
│  │ positions, holdings, funds, prices, watchlist, journal  │
│  └─────────────────────────────────────────────────────────┤
│  ┌─────────────────────────────────────────────────────────┤
│  │ Unified Broker Client Layer (BrokerFactory pattern)     │
│  │  • Upstox Service (Upstox JS SDK)                       │
│  │  • Binance Service (Spot + Futures via @binance/cli)   │
│  └─────────────────────────────────────────────────────────┤
│  ┌─────────────────────────────────────────────────────────┤
│  │ WebSocket Services (Real-time data & monitoring)        │
│  │  • BinancePriceService: Futures ticker (24hr stream)   │
│  │  • BinanceOrderMonitor: Order fill tracking + SL/TP    │
│  │  • Upstox: OAuth-gated market data streams             │
│  └─────────────────────────────────────────────────────────┤
│  ┌─────────────────────────────────────────────────────────┤
│  │ Supporting Services                                      │
│  │  • JournalSyncService: Binance fill → DB trade history │
│  │  • EncryptionService: AES-256-CBC API key at-rest      │
│  │  • PushNotificationService: Web push (VAPID)            │
│  │  • DemoAccountService: Testnet trading (optional)       │
│  └─────────────────────────────────────────────────────────┤
│  ┌─────────────────────────────────────────────────────────┤
│  │ MongoDB (14 models)                                      │
│  │  Users, Accounts, Sessions, Watchlists, Trades          │
│  │  Candles, Research, Journal, Settings, Invites, etc.   │
│  └─────────────────────────────────────────────────────────┤
└─────────────────────────────────────────────────────────────┘
```

---

## Core Architecture Patterns

### 1. Unified Broker Client Layer (BrokerFactory)

**File**: [web-server/src/lib/broker-factory.ts](../web-server/src/lib/broker-factory.ts)

All broker SDK interactions go through the `BrokerFactory`, which:
- Takes an account record (with encrypted credentials)
- Returns a unified client instance (Upstox or Binance)
- Handles credentials decryption on-the-fly

**Usage**:
```typescript
// In routes, never instantiate brokers directly
const upstoxClient = BrokerFactory.getUpstoxClient(account);
const binanceClient = BrokerFactory.getBinanceClient(account);
```

**Broker-Specific SDKs**:
- **Upstox** (`upstox-js-sdk` npm package): Upstox's official SDK
- **Binance** (`@binance/connector` npm package): Official Binance connector

Each service wraps its SDK:
- [BinanceService](../web-server/src/lib/binance-service.ts): Spot + Futures order placement, position queries
- [UpstoxService](../web-server/src/lib/upstox-service.ts): Upstox order & position management

**Rate Limiting** (Binance): Uses `bottleneck` npm package to track IP weight and queue requests within Binance's 1200 weight/min limit.

---

### 2. WebSocket Services & Real-Time Data

#### 2.1 BinancePriceService (24hr Ticker Stream)

**File**: [web-server/src/lib/binance-price-service.ts](../web-server/src/lib/binance-price-service.ts)

Connects to `wss://fstream.binance.com/market/ws/!ticker@arr` (Binance Futures routed market stream), streaming all symbols' 24hr price tickers in real-time.

**Reconnection Logic**:
- Infinite retry on WebSocket close
- Exponential backoff: delay = `initialDelay × 1.5^(attemptNumber-1)`, capped at 2 minutes
- Continuously fetches 5-minute OHLCV candles per symbol (rate-limited, rotates through symbols every 5 sec)
- Stores ticker data in-memory and caches candles in MongoDB
- A silence watchdog ([ticker-feed-watchdog.ts](../web-server/src/lib/ticker-feed-watchdog.ts)) terminates sockets that stay open without delivering valid ticker messages, and reconnects them

**Used by**: Frontend price display, chart data, alert thresholds. Endpoints for all feeds are listed in [BINANCE_MARKET_FEEDS.md](./BINANCE_MARKET_FEEDS.md).

#### 2.2 BinanceOrderMonitor (Order Fill Tracking)

**File**: [web-server/src/lib/binance-order-monitor.ts](../web-server/src/lib/binance-order-monitor.ts)

Per-account WebSocket listener to Binance User Data Stream. Monitors:
- **Order fills**: Sends push notifications when orders fill
- **SL/TP auto-cancel**: When one order (SL or TP) fills, automatically cancels the other
- **Position updates**: Tracks entry, exit, quantity, margin
- **listenKey renewal**: Refreshes every 30 minutes (per Binance API requirement)
- **Fallback polling**: Every 30 seconds, queries open orders (in case WebSocket orphans an order)

**Used by**: Real-time order tracking, position updates, trade journal synchronization.

#### 2.3 Upstox WebSocket

The Upstox service offers a market data WebSocket stream (gated by OAuth). It is:
- User-initiated (requires account credentials)
- Quote depth & LTP (last-traded-price) updates
- Optional; used only if the user connects an Upstox account

The browser client ([upstox-websocket.ts](../ui/src/lib/upstox-websocket.ts)) authorizes through `GET /api/upstox/market-data/authorize` and seeds prices from `GET /api/upstox/market-data/quotes`, both via the authenticated API client. Upstox trading on the Terminal is incomplete (order placement, instrument keys): see BG-040.

#### 2.4 Browser Feeds (Terminal)

- **Ticker** ([binance-websocket.ts](../ui/src/lib/binance-websocket.ts)): one socket on the all-market ticker stream. It reconnects forever (3s doubling, capped at 2 minutes) and recycles a socket silent for 60s. `useWatchlist` is its only consumer: it subscribes every symbol with one shared handler, releases a run's subscriptions on cleanup, and disconnects when the account, type or segment changes.
- **Order book** (`MarketDepth`): per-symbol `@depth20@100ms` stream (Futures `/public/ws`, payload `b`/`a`). The component is remounted per account/market/symbol, shows only fresh data (no placeholder book), and reconnects with a watchdog.

---

### 3. Trade Journal & Execution History

**Files**:
- [JournalSyncService](../web-server/src/lib/journal-sync-service.ts)
- [JournalSync model](../web-server/src/models/journal-sync.ts)
- [JournalTrade model](../web-server/src/models/journal-trade.ts)

Every time a Binance futures order fills, the `BinanceOrderMonitor` triggers `JournalSyncService.syncFills()`:

1. Fetches all fills from Binance for that symbol & position side (within a time window)
2. Computes net quantity, average entry/exit price, P&L
3. Upserts a `JournalTrade` record (one per symbol per position side per cycle)
4. Records sync metadata (`JournalSync`) for resumability on outages

This creates a searchable, timestamped trade history viewable in the "Journal" tab.

---

### 4. Authentication & Authorization

**Middleware**: [web-server/src/lib/auth-middleware.ts](../web-server/src/lib/auth-middleware.ts)

- `requireAuth`: Verifies JWT session token; attaches `req.user` to request
- `requireAccountAccess`: Validates that the requested account belongs to the user; attaches `req.account` to request

All routes that touch broker assets must use both:
```typescript
router.get(
  "/positions",
  requireAuth,
  requireAccountAccess,
  asyncHandler(async (req, res) => {
    // req.user and req.account are now safe
  })
);
```

**Session Management**:
- Access tokens are 30-minute HS256 JWTs signed with `JWT_SECRET` (compared in constant time). They are returned in the JSON response, stored by the UI in `localStorage`, and sent as `Authorization: Bearer`. There is no auth cookie.
- `?token=` is accepted only on Server-Sent Events requests (`EventSource` can't set headers), and morgan access logs redact token query values.
- Refresh tokens are random values stored in MongoDB and rotated on every refresh, with multi-session support.
- `express-session` (cookie signed with `SESSION_SECRET`) is used only during OAuth flows.

**Express 5 notes**: read named params with `routeParam(req, name)` ([route-params.ts](../web-server/src/lib/route-params.ts)). `defaultEmptyBody` ([express-compat.ts](../web-server/src/lib/express-compat.ts)) restores `req.body = {}` when no body was parsed.

---

### 5. Data Encryption & Security

**File**: [web-server/src/lib/encryption.ts](../web-server/src/lib/encryption.ts)

API keys and secrets are **encrypted at rest** using AES-256-CBC:
- Key: SHA-256 of the `ENCRYPTION_KEY` env var (any string). If it is unset in production, a `[SECURITY]` error is logged and a built-in default key is used. Rotating the key needs a re-encryption migration (BG-043).
- Storage format: `<32-hex IV>:<hex ciphertext>`, with a random IV per value. There is **no authentication tag**; moving to authenticated AES-256-GCM is BG-043.
- `Account` model hooks encrypt `apiKey`/`apiSecret` on `save` and on `findOneAndUpdate`/`updateOne`/`updateMany` (both top-level fields and `$set`). `post('find'/'findOne'/'findOneAndUpdate')` hooks decrypt values that look encrypted.
- `AppConfig` encrypts the sensitive fields of `sensitive` entries on save.
- Before November 2026, editing an account's keys through the API stored them in plaintext. [`scripts/reencrypt-account-credentials.cjs`](../web-server/scripts/reencrypt-account-credentials.cjs) finds and re-encrypts such rows (dry run by default, `--apply` to write).

Never log or return plaintext credentials.

---

### 6. MongoDB Data Model

**Models** (14 total in [web-server/src/models/](../web-server/src/models/)):

| Model | Purpose |
|-------|---------|
| `User` | User profiles, OAuth identity |
| `Account` | Broker account (Upstox/Binance) with encrypted credentials |
| `RefreshToken` | Token rotation for JWT refresh flow |
| `Watchlist` | Per-account symbol watchlists |
| `JournalTrade` | Trade history (entry/exit, P&L, filled fills) |
| `JournalSync` | Metadata for journal syncing (resumability) |
| `Instrument` | Symbol metadata (exchange, lot size, tick size) |
| `GymSession` | Paper trading (backtesting) session |
| `GymDrill` | Standalone perception drill session (pivot marking, momentum, alignment) |
| `HistoricalDataCache` | Cached **closed** candles (with `closeTime`). Read/written only via [candle-cache.ts](../web-server/src/lib/candle-cache.ts): served only when the cache provably covers the requested range |
| `PushSubscription` | Browser push notification subscriptions (VAPID) |
| `UserSettings` | Per-user preferences (theme, notifications, etc.) |
| `AppConfig` | Global app config (feature flags, API keys for shared services) |
| `Invite` | Signup invite codes |

---

### 7. Frontend Architecture (Next.js App Router)

**Key Files**:
- [src/lib/api.ts](../ui/src/lib/api.ts): Centralized axios client with token refresh interceptor
- [src/contexts/](../ui/src/contexts/): Auth, Account, TradingData contexts
- [src/components/](../ui/src/components/): Feature components (trading, orders, positions, journal, etc.)
- [src/app/](../ui/src/app/): Next.js App Router structure

**State Management**:
1. **AuthContext**: User login state, JWT token
2. **AccountContext**: Active account, list of accounts
3. **TradingDataContext**: Positions, orders, funds and symbol rules for the selected account + active symbol (`/api/trading/summary` for Binance)

**Terminal data flow** (`/terminal`):
- `TradingDataContext.refreshAll` tags every request with a scope (`account:symbol:auth`) and a sequence number. A response is applied only if it is still the latest request for the current scope. Dedupe and throttle are per scope.
- `refreshAll({ force: true })` (used after place, close, cancel and SL/TP) bypasses the throttle, the client caches and the server's 10s summary cache (`?fresh=1`). Summary responses are `Cache-Control: no-store`.
- Account switches replace account-scoped state (from that account's local cache, or empty). A failed refresh surfaces as `error` instead of empty lists.
- `dataScope` (`accountId`, `symbol`, `asOf`) is granted only by verified summary data. `trading-readiness.ts` blocks sizing and submission until funds and symbol rules are verified and fresh for the current account and symbol.
- The order form validates SL/TP against the entry side. The backend validates SL/TP against mark price (and limit price) **before** placing the entry, and replaces only the matching `closePosition` stop.
- Charts (`MultiTimeframeChart`): `runIdRef` owns the chart lifecycle. Data loads use per-chart load tokens. Live candles bucket by exchange-aligned periods (`getCandlePeriod`: weeks start Monday 00:00 UTC, months on the 1st), and only charts whose candle closed are refreshed, merged into existing history.

**Offline Support**:
- 5-minute candlestick data stored in IndexedDB
- On reconnect, app syncs gaps via the backend
- PWA manifest enables home screen installation

---

### 8. Async Error Handling

Async route handlers are wrapped in `asyncHandler` (project convention):

```typescript
import asyncHandler from "../lib/async-handler";

router.get("/my-endpoint", asyncHandler(async (req, res) => {
  // Unhandled promise rejections are now caught
}));
```

Express 5 forwards rejected promises to the error middleware on its own. The wrapper is kept for consistency and for code that may run under other routers, and the global error handler turns errors into `500` JSON responses.

---

### 9. Trading Gym (Methodology Trainer)

**Files**:
- [web-server/src/gym/](../web-server/src/gym/): Pure domain module for TA, rules, risk governor, drills, and process scoring
- [GymSession Model](../web-server/src/models/gym-session.ts): Gym session schema (v2) with thesis, governor, scorecard, and warm-up prefix
- [GymDrill Model](../web-server/src/models/gym-drill.ts): Standalone TA drill sessions, answer keys, and grading metrics

**Architecture**:
- Pure domain logic in `src/gym/` (no Mongoose imports in barrel `src/gym/index.ts`) allows fast Vitest coverage
- Server-side indicator warm-up (`WARMUP = 250` main bars stored in `warmupCandles`) solves long-period EMA/RSI/ATR seed initialization
- Forming higher timeframe bar aggregation without leaking future HTF candles
- Mechanical risk governor enforcing consecutive loss halting (3 losses), peak buffer give-back halting (25%), and risk tier transitions (`WARMUP` -> `REDUCED` -> `FULL`)
- Perceptual TA drills (Pivot identification with ±1 bar tolerance, RSI momentum zones, MTF alignment matrix)
- Dual-scorecard reveal (Process Score /100 & P&L % Capital / R side-by-side) with Pearson correlation calculation
- METHOD session writes refresh the governor using realized cash returns divided by starting capital; position sizing uses current realized equity. Peak buffers are reconstructed from closed trade history.
- Thesis preview and placement calculate ATR from warm-up plus revealed candles only. Stops may sit beyond structural invalidation (`Stop <= Invalidation < Entry < Target` for longs; reversed for shorts).
- Trades store immutable `initialStopLoss` for R accounting. Older trades recover their initial stop from the first stop-history entry, then thesis, then current stop.
- Reveal, natural completion, and abandonment persist process scorecards and include them in session responses. Active scorecard reads are live previews and never persist. Natural completion settles open trades at the last close and cancels pending entries before scoring.
- Gym routes wait for `AuthProvider` before mounting protected requests. API callers and the provider share one refresh promise; rejected refresh credentials clear both browser storage and the current tab’s auth state.
- Gym API calls normalize route constants with `getApiPath` because the shared Axios client already supplies `/api`.
- FREE and legacy sessions expose market/limit order controls. Alignment drills display all three timeframes and offer all four backend verdicts.

---

## Deployment Architecture

### Environment Variables

**Backend** ([.env.example](../web-server/.env.example)):
- `PORT`: Server port (default 8000)
- `NODE_ENV`: `development` or `production`
- `MONGODB_URI`: MongoDB connection string
- `JWT_SECRET`: signs access tokens. **Required in production** (startup fails without it)
- `SESSION_SECRET`: signs the `express-session` cookie used by OAuth flows. **Required in production**
- `ENCRYPTION_KEY`: credential encryption key (any string; SHA-256-derived). Set it in production (see §5)
- `ALLOWED_ORIGINS`, `FRONTEND_URL`, `BASE_URL`: CORS allowlist and redirect URLs
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`: OAuth
- `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`: Web push notifications
- `GEMINI_API_KEY`: AI research (optional)
- `DEMO_BINANCE_*`: Demo testnet account (optional)

**Frontend** ([ui/.env.example](../ui/.env.example)):
- `NEXT_PUBLIC_API_URL`: Backend URL (omit for local dev; proxies /api)
- `PORT`: Dev server port (default 3020)

### Build & Run

Node 24 LTS (repo-root `.nvmrc`) and pnpm.

**Backend**:
```bash
pnpm build      # Compiles TypeScript → dist/
pnpm start      # Runs dist/server.js
```

**Frontend**:
```bash
pnpm build      # Next.js production build
pnpm start      # Serves optimized bundle
```

Production deploys run through `.github/workflows/deploy-prod.yml` (SSH, `pnpm install && pnpm build`, pm2). That uses the newest Node installed under `~/.nvm` on the server.

---

## Scaling Considerations

**Current Architecture**:
- Single backend instance
- MongoDB single replica (or Atlas)
- No caching layer (Redis)
- No message queue (for async jobs)

**Future Scaling**:
- Redis for session storage, price cache, rate limiter state
- Bull queue for background jobs (research cron, journal sync batches)
- Multiple backend instances behind a load balancer
- MongoDB replica set for HA

---

## Security Checklist

- ✅ API keys encrypted at rest (AES-256-CBC, on every save/update path; GCM planned in BG-043)
- ✅ JWT via Bearer header; no committed fallback secrets in production; tokens kept out of URLs and logs
- ✅ CORS allowlist per origin
- ✅ Session & account access control via middleware
- ✅ No plaintext credentials in logs
- ✅ Rate limiting on Binance (IP weight tracking); symbol search requires auth and uses cached exchange info
- ✅ Watchlist inputs validated (ids, slugs, symbols)
- ✅ OAuth 2.0 for Upstox (user-initiated)

---

## Troubleshooting

### BinancePriceService not reconnecting?
Check logs for WebSocket URL, firewall rules for `wss://fstream.binance.com`. Verify `ALLOWED_ORIGINS` includes the frontend URL.

### Journal sync missing trades?
Ensure MongoDB is running and the `JournalSync` collection exists. Check `BinanceOrderMonitor` logs for fill events. Verify account has active User Data Stream (`listenKey`).

### SL/TP not auto-cancelling?
Verify the `BinanceOrderMonitor` is instantiated when the account is loaded. Check Binance API key has `Future` permission. Monitor order fill notifications.

---

## See Also

- [Agent handbook](../AGENTS.md): code standards and conventions
- [Terminal audit](./TERMINAL_AUDIT.md): findings, fixes, dependency upgrade log
- [Binance market feeds](./BINANCE_MARKET_FEEDS.md)
- [Backend README](../web-server/README.md) — API reference
- [Frontend README](../ui/README.md) — UI setup & architecture
- [Roadmap](./ROADMAP.md) · [Backlog](./BACKLOG.md)
