# Spikey Coins Express Backend

Express 5 backend for the Spikey Coins trading platform.

## Features

- **REST API** for trading operations across **Upstox** and **Binance** (Spot + USD-M Futures)
- **MongoDB** (Mongoose 9) for persistence, with credentials encrypted at rest
- **Real-time feeds**: Binance ticker service, per-account order monitor (fills, SL/TP auto-cancel)
- **Trade journal** sync from Binance fills, **Trading Gym**, market research (Gemini)
- **TypeScript 6**, Vitest tests, ESLint 9 flat config

## Getting Started

### Prerequisites

- Node.js 24 LTS (repo-root `.nvmrc`) and pnpm
- MongoDB (local or Atlas)
- Broker credentials (Upstox / Binance) for live trading

### Installation

```bash
cd web-server
pnpm install
```

### Configuration

```bash
cp .env.example .env
```

Set at least `MONGODB_URI`, `JWT_SECRET`, `SESSION_SECRET`, `ENCRYPTION_KEY` and `ALLOWED_ORIGINS`. See [Environment Variables](#environment-variables).

### Running the Server

```bash
pnpm dev            # ts-node-dev with reload, http://localhost:8000
pnpm build          # tsc → dist/
pnpm start          # node dist/server.js
pnpm start:debug    # with the Node inspector on 9229
```

## API Endpoints

All `/api` routes except auth, health and public market data require `Authorization: Bearer <access token>`. Routes that act on a broker account also take an `accountId` and verify ownership (`requireAccountAccess`).

#### Authentication (`/api/auth`)

- `POST /register` (invite code required), `POST /login`, `POST /refresh` (rotates the refresh token)
- `GET /status`, `GET|POST /logout`
- `GET /google`, `GET /google/callback`: Google OAuth
- `GET|POST /upstox/login`, `GET /upstox/callback`, `POST /upstox/sandbox-token`: Upstox OAuth
- `POST /binance/validate`: validate Binance API keys

#### Accounts (`/api/accounts`)

- `GET /`, `POST /`, `GET /:id`, `PUT|PATCH /:id`, `DELETE /:id` (deactivate)

#### Trading

- `GET /api/trading/summary?accountId&symbol[&fresh=1]`: aggregated positions, orders, funds and verified symbol rules for the Terminal. `fresh=1` bypasses the 10s server cache. Responses are `no-store`.
- `GET /api/funds`, `GET /api/positions`, `GET /api/holdings`
- `GET /api/orders`, `POST /api/orders/place`, `PUT /api/orders/modify`, `DELETE /api/orders/:orderId`
  - Futures orders with `stopLoss`/`takeProfit` are validated against mark price (and limit price) **before** the entry is placed; an invalid stop rejects the order.
  - MARKET entries replace only the existing `closePosition` stop of the same kind; LIMIT entries add quantity-based reduce-only stops.
  - Reduce-only orders skip MIN_NOTIONAL. Binance **spot** orders with SL/TP are rejected (BG-042).
- `GET /api/binance/position-details`, `GET /order-history`, `GET /trade-history`, `POST /leverage`, `POST /margin-type`, `GET /price`, `GET /ticker`, `GET /exchange-info`, `GET /test`

#### Market Data

- `GET /api/historical-data?vendor&symbol&interval[&fromDate&toDate&accountId&marketType]`: candles. Cached closed candles are served only when they fully cover the range.
- `GET /api/prices`, `GET /api/prices/:symbol`, `GET /api/prices/service/stats`
- `GET /api/search/symbols?query&vendor`: authenticated. Binance results come from cached USD-M Futures exchange info (`market=spot` for spot).
- `GET /api/upstox/market-data/{ltp,ohlc,quotes,authorize,proto}`, `POST /api/upstox/instruments/resolve`
- `/api/ticker…`, `/api/market/overview…`, `/api/summaries`: market-watch data (crypto module)
- `GET /api/markets/{health,tickers,tickers/:symbol,candles/:symbol,providers}`

#### Watchlists (`/api/watchlist`)

- `GET /`, `POST /`, `DELETE /:id`
- `GET /symbols`, `POST /symbols`, `DELETE /symbols?symbol&(watchlistId | accountId+marketType)`
- `GET /system/:type`: system watchlists (e.g. `binance-futures`)
- Inputs are validated: ObjectId ids, slug `marketType`, symbol pattern, names up to 50 characters.

#### Journal (`/api/journal`)

- `POST /sync`, `GET /sync/stream` (Server-Sent Events; `?token=` accepted here), `GET /sync/status`
- `GET /trades`, `GET /stats`, `GET /chart/equity`, `GET /chart/daily-pnl`

#### Trading Gym (`/api/gym`)

- `GET /rules`, `GET /session/active`, `POST /session/new`, `GET /session/:id`, `GET /sessions`
- `POST /session/:id/{wait,thesis/preview,trade,trade/cancel,close,modify-stop,abandon,reveal}`
- `GET /session/:id/scorecard`, `GET /stats`, `GET /chart/process-vs-pnl`, `GET /chart/equity`
- `POST /drills/start`, `POST /drills/:id/submit`, `GET /drills/history`

#### Other

- `/api/notifications`: `GET /vapid-public-key`, `POST /subscribe`, `DELETE /unsubscribe`, `GET /subscriptions`, `POST /test`
- `/api/settings`: `GET /`, `PUT|PATCH /`
- `/api/invites`: `POST /`, `GET /`, `DELETE /:code`
- `/api/admin` (admin role): status, users and roles, research jobs, market-cap sync, system info, logs
- `GET /health`

## Project Structure

```
web-server/
├── scripts/
│   └── reencrypt-account-credentials.cjs  # Re-encrypt plaintext credentials (dry run by default)
├── src/
│   ├── gym/                 # Pure domain module (TA math, rules, governor, drills, scoring)
│   ├── lib/
│   │   ├── broker-factory.ts              # Unified broker client factory
│   │   ├── binance-service.ts, binance-futures.service.ts, binance-spot.service.ts
│   │   ├── binance-futures-order.service.ts  # Futures order placement with SL/TP safety rules
│   │   ├── binance-price-service.ts       # Futures ticker WebSocket (+ silence watchdog)
│   │   ├── binance-order-monitor.ts       # Order fill tracking, SL/TP auto-cancel
│   │   ├── upstox-service.ts              # Upstox API
│   │   ├── candle-cache.ts                # Closed-candle cache rules (read/write)
│   │   ├── encryption.ts                  # AES-256-CBC for credentials
│   │   ├── secrets.ts                     # requiredSecret(), redactUrl()
│   │   ├── auth-middleware.ts             # requireAuth, requireAccountAccess, JWT
│   │   ├── route-params.ts, express-compat.ts  # Express 5 helpers
│   │   ├── journal-sync-service.ts, push-notification-service.ts
│   │   └── format-utils.ts, limiter.ts, async-handler.ts, mongodb.ts
│   ├── models/              # Mongoose schemas (account, user, refresh-token, watchlist,
│   │                        # journal-*, instrument, gym-*, historical-data-cache,
│   │                        # push-subscription, user-settings, app-config, invite)
│   ├── routes/              # API endpoints (auth/ is split by provider)
│   ├── crypto/              # Market data module (ticker, candles, overview, research)
│   ├── markets/             # Multi-provider markets API
│   ├── proto/               # Protocol buffers (Upstox MarketDataFeed)
│   ├── jobs/                # Background cron jobs (e.g., researchCron)
│   └── server.ts            # Express app
├── eslint.config.mjs
├── package.json
└── tsconfig.json
```

## Development

```bash
pnpm type-check
pnpm test           # vitest run
pnpm lint           # eslint src (flat config)
pnpm lint:fix
pnpm build
```

## Environment Variables

| Variable | Description | Notes |
| --- | --- | --- |
| `PORT` | Server port | default 8000 |
| `NODE_ENV` | `development` / `production` | |
| `MONGODB_URI` | MongoDB connection string | `DATABASE_NAME` optional |
| `JWT_SECRET` | Signs access tokens | **required in production** |
| `SESSION_SECRET` | Signs the OAuth session cookie | **required in production** |
| `ENCRYPTION_KEY` | Credential encryption key | set in production; rotation needs re-encryption (BG-043) |
| `ALLOWED_ORIGINS` | CORS allowlist (comma-separated) | |
| `BASE_URL`, `FRONTEND_URL` | Callback / redirect URLs | |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` | Google OAuth | |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Web push | |
| `GEMINI_API_KEY`, `AI_MODEL` | Market research | optional |
| `COINGECKO_API_KEY` | Market-cap data | optional |
| `DEMO_BINANCE_*`, `DEMO_ACCOUNT_NAME` | Shared demo (testnet) account | optional |

## Security Notes

- Credentials are encrypted at rest on every save/update path and never returned or logged.
- JWTs travel in the `Authorization` header. `?token=` is accepted only for SSE, and access logs redact token query values.
- There are no built-in fallback secrets in production.
- CORS allows only configured origins.
- After deploying the November 2026 credential fix, run `node scripts/reencrypt-account-credentials.cjs` (after `pnpm build`) to find accounts with plaintext keys, then `--apply`.

## Support

See the [root README](../README.md), the [agent handbook](../AGENTS.md) and the [Architecture guide](../docs/ARCHITECTURE.md).
