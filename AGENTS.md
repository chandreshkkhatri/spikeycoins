# Spikey Coins - AI Agent Handbook

Welcome, Agent! This guide outlines the codebase structure, engineering design patterns, and standards you must follow when working in the Spikey Coins repository.

---

## 📂 Repository Structure

Spikey Coins is a monorepo consisting of:
*   **`ui/`**: Frontend built with Next.js 16 (App Router), React 19, Tailwind CSS 4, Radix UI, and TypeScript.
*   **`web-server/`**: Backend REST API built with Node.js 24, Express 5, TypeScript, and MongoDB (Mongoose 9).
*   **`docs/`**: Architecture, roadmap, backlog, audits, and developer guides.

Both packages use **pnpm** (`pnpm-lock.yaml`) and **Node 24 LTS** (repo-root `.nvmrc`; `nvm use`).

```
spikeycoins/
├── docs/                # Project documentation & guides
├── ui/                  # Next.js Frontend
│   └── src/
│       ├── app/         # App router (routes/pages)
│       ├── components/  # Core UI & Feature components
│       ├── contexts/    # Shared React contexts (auth, accounts, trading data, theme)
│       ├── hooks/       # Shared hooks (useAccountCardData, useMediaQuery)
│       └── lib/         # API client, WebSocket clients, formatting, caches
└── web-server/          # Express Backend
    ├── scripts/         # One-off operational scripts (dry-run by default)
    └── src/
        ├── lib/         # Broker interfaces, middlewares, and services
        ├── models/      # Mongoose Database models
        └── routes/      # Express API endpoints
```

---

## 🛠️ Core Technical Architecture

### 1. Unified Broker Client Layer
Spikey Coins unifies multiple brokers under a single API surface.
*   **Initialization:** Never instantiate broker API SDKs directly in routes. Always use `BrokerFactory` in [broker-factory.ts](web-server/src/lib/broker-factory.ts):
    ```typescript
    const upstoxClient = BrokerFactory.getUpstoxClient(account);
    const binanceClient = BrokerFactory.getBinanceClient(account);
    ```
*   **Data Formatting:** Always format responses with the helpers in [format-utils.ts](web-server/src/lib/format-utils.ts) (e.g., `formatPosition`, `formatOrder`) so the client receives consistent JSON.

### 2. Backend Authentication & Authorization
Backend routes use the middlewares in [auth-middleware.ts](web-server/src/lib/auth-middleware.ts):
*   `requireAuth`: Requires a valid JWT in the `Authorization: Bearer` header. A `?token=` query parameter is accepted **only** on Server-Sent Events requests (`Accept: text/event-stream`, i.e. `EventSource`). Access logs redact token query values.
*   `requireAccountAccess`: Validates that the requested broker account belongs to the user, then attaches `req.account`.
*   **Async Route Wrapping:** Wrap async endpoints in `asyncHandler` (project convention; it keeps error handling uniform):
    ```typescript
    router.get("/my-route", requireAuth, requireAccountAccess, asyncHandler(async (req, res) => {
      // Async business logic here
    }));
    ```
*   **Express 5 specifics:** read named route params with `routeParam(req, "id")` ([route-params.ts](web-server/src/lib/route-params.ts)), because Express 5 types params as `string | string[]`. `req.body` defaults to `{}` via `defaultEmptyBody` ([express-compat.ts](web-server/src/lib/express-compat.ts)). Route paths must use path-to-regexp v8 syntax (named wildcards, no `:param?`).
*   **Secrets:** read secrets through `requiredSecret()` ([secrets.ts](web-server/src/lib/secrets.ts)). `JWT_SECRET` and `SESSION_SECRET` are required in production (the server refuses to start without them).
*   **Input validation:** validate ids (`/^[a-f0-9]{24}$/`), slugs and symbols before they reach Mongoose queries, and narrow `req.query` values to strings (see `invalidWatchlistInput` in [watchlist.ts](web-server/src/routes/watchlist.ts)).

### 3. Data at Rest
*   Broker credentials are encrypted by Mongoose hooks on the `Account` model (save **and** update paths; top-level fields and `$set`). Never write credentials through code paths that bypass the model.
*   Mongoose 9: pre/post middleware must **not** take `next`; use `returnDocument: "after"` instead of `new: true`.
*   Candle cache ([candle-cache.ts](web-server/src/lib/candle-cache.ts)): store only **closed** candles (by Binance `closeTime`), and serve from cache only when it provably covers the requested range. Use `readCoveredCandles` / `saveClosedKlines`; don't query `HistoricalDataCache` directly.

### 4. Price Feeds & WebSockets
*   **Binance Price Service:** [binance-price-service.ts](web-server/src/lib/binance-price-service.ts) caches 24hr Futures tickers (`/market/ws/!ticker@arr`) with infinite reconnect (exponential backoff, capped at 2 minutes) and a silence watchdog. Endpoints are listed in [BINANCE_MARKET_FEEDS.md](docs/BINANCE_MARKET_FEEDS.md).
*   **Client ticker:** [binance-websocket.ts](ui/src/lib/binance-websocket.ts) also reconnects forever (3s → 2 min backoff) and recycles a socket that is silent for 60s. `useWatchlist` owns its subscriptions: subscribe with the shared handler and release them on cleanup.

---

## 📝 Rules of Engagement

1.  **Strict Type Safety:**
    *   Avoid `any`. Define appropriate TypeScript interfaces.
    *   Before concluding your work, verify both packages:
        ```bash
        cd web-server && pnpm type-check && pnpm test && pnpm lint
        cd ../ui && pnpm type-check && pnpm test && pnpm lint
        ```
        Run `pnpm build` in `ui/` for changes that touch styling, routing or configuration.
2.  **Middlewares & Security:**
    *   All endpoints that touch broker assets or user portfolios must enforce `requireAuth` and `requireAccountAccess`.
    *   Never write credentials, tokens or secret keys to logs or responses.
3.  **Frontend State & Async Safety:**
    *   Use the unified contexts (`useAuth`, `useAccount`, `useTradingData`) rather than fetching ad-hoc data.
    *   **Tag async results with what they were requested for** (account, symbol, timeframe…) and drop them if the selection changed meanwhile. `trading-data-context` does this with a scope key plus a request sequence; the chart uses per-chart load tokens. Clear account-scoped state on account switch instead of keeping the previous account's data.
    *   After a mutation (place/close/cancel/SL-TP), refresh with `refreshAll({ force: true })` so throttles and caches don't serve a pre-mutation snapshot.
    *   Order sizing and submission are gated by verified, fresh funds and symbol rules (`trading-readiness.ts`); don't bypass the gate.
    *   Stabilize references in `account-context` during background refreshes to avoid abort-and-restart cycles in funds polling.
4.  **Tests:** Fixes ship with a regression test that fails without the fix. Mock the API contract the server actually implements (check the route), not an assumed shape.

---

## 📊 Sprint Organization & Deliverables

Spikey Coins is organized in **sprints**. Each sprint has:

1. **Scope Definition**: Clear list of features, fixes, or refactorings (from the [Backlog](docs/BACKLOG.md))
2. **Implementation**: Code changes with type safety, middleware enforcement, and state stabilization
3. **Documentation**: Update relevant docs (README, architecture, guides) to reflect new features
4. **Verification**: Run tests, type-check, lint, and manually test the UI

### Current Status (November 2026)

**Done:**
- ✅ Multi-broker unification (Upstox, Binance) via BrokerFactory
- ✅ Real-time price feeds with infinite retry + exponential backoff and silence watchdogs (server and client)
- ✅ Order execution with SL/TP validation before entry, targeted SL/TP replacement, and SL/TP auto-cancellation
- ✅ API key encryption at rest (AES-256-CBC; see BG-043 for the planned GCM migration) on every save/update path
- ✅ Trade journal auto-sync from Binance fills
- ✅ PWA support with offline IndexedDB candle cache
- ✅ Centralized API client on frontend with token refresh (charts included)
- ✅ Authentication via email/password (invite-only), Google OAuth, Upstox OAuth; refresh token rotation
- ✅ Trading Gym Methodology Trainer (Thesis gating, Risk Governor, TA Drills, Process Scoring, Correlation)
- ✅ Terminal audit: 52 of 57 findings fixed. See [TERMINAL_AUDIT.md](docs/TERMINAL_AUDIT.md)
- ✅ Platform upgrades: Node 24, Express 5, Mongoose 9, Next 16.4 / React 19.3, Tailwind 4, TypeScript 6, ESLint 9 flat config

**Known gaps:** Upstox order placement on the Terminal (BG-040), Binance spot SL/TP (BG-042, spot orders with SL/TP are rejected), msw 3 and TypeScript 7 (blocked, see the audit's dependency section).

### Future Sprints

Each sprint will:
1. Pick 3-5 items from the [Backlog](docs/BACKLOG.md)
2. Estimate effort (small/medium/large)
3. Document completion in this handbook and backlog
4. Update [Roadmap](docs/ROADMAP.md) if timeline changes

**Backlog Items** (next sprint candidates):
- BG-043: Encryption-at-rest migration (AES-256-GCM, require `ENCRYPTION_KEY`)
- BG-040: Upstox on the Terminal (order placement, instrument keys)
- BG-002: Trailing Stop Loss tracking
- BG-003: TradingView webhook integration

When picking backlog items, prioritize:
1. **Security**: Any auth/encryption/key management issues
2. **Reliability**: WebSocket reconnection, error handling, data sync
3. **User Impact**: Features that improve trading experience

---

## 📚 Further Reading

*   [Architecture](docs/ARCHITECTURE.md): system design, broker layer, WebSocket services, data models
*   [Terminal audit](docs/TERMINAL_AUDIT.md): findings, fixes and dependency upgrade log
*   [Binance market feeds](docs/BINANCE_MARKET_FEEDS.md): stream endpoints and feed health
*   [Roadmap](docs/ROADMAP.md): project phases and milestones
*   [Backlog](docs/BACKLOG.md): prioritized engineering task list
*   [Backend README](web-server/README.md) / [Quickstart](web-server/QUICKSTART.md): API reference
*   [Frontend README](ui/README.md): UI setup & state management
