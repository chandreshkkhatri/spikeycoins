# Spikey Coins - Frontend UI

Next.js frontend for the unified multi-broker trading platform: Next.js 16 (App Router), React 19, Tailwind CSS 4 and Radix UI.

## Features

- **Trading Terminal** (`/terminal`): watchlist, multi-timeframe charts, order book, order entry and positions/orders/history panel for Binance Futures. Upstox is partially supported (see BG-040).
- **Portfolio & Trading**: positions, orders, holdings and funds across Upstox and Binance accounts.
- **Market Watch**: market overview, gainers/losers and a screener (`/market-watch`).
- **Journal**: trade history synced from Binance fills, with stats and charts.
- **Trading Gym**: methodology trainer with replay sessions and TA drills (`/gym`).
- **PWA**: installable, with an offline IndexedDB candle cache.

## Getting Started

Requires Node 24 LTS (repo-root `.nvmrc`) and pnpm.

### Installation

```bash
cd ui
pnpm install
```

### Environment Configuration

```bash
cp .env.example .env
```

Set `NEXT_PUBLIC_API_URL` **only if the backend is non-local**. For local development the app proxies `/api` to the development backend.

```env
# Local dev (backend on same host): omit or leave empty
# NEXT_PUBLIC_API_URL=

# Staging/prod: point to your backend server
NEXT_PUBLIC_API_URL=https://api.example.com

# Dev server port (.env.example uses 3020; scripts/dev.mjs falls back to 3000)
PORT=3020
```

### Development Server

```bash
pnpm dev
```

Opens at `http://localhost:3020` (configurable via `PORT`). The dev server is launched through the `scripts/dev.mjs` wrapper, which sets up the environment and port.

> After upgrading Next.js, delete the git-ignored `.next/dev` folder once. Route types generated there by an older dev server can break `pnpm type-check`.

### Build & Production

```bash
pnpm build
pnpm start
```

## Project Structure

```
ui/
├── src/
│   ├── app/                      # Next.js App Router
│   │   ├── (auth)/               # login, OAuth callback
│   │   └── (routes)/             # terminal, trading, portfolio, market-watch,
│   │                             # journal, gym, brokers, settings, admin, command-center
│   ├── components/               # Feature & UI components
│   │   ├── watchlist/            # Terminal: Watchlist, TradingWindow, MultiTimeframeChart,
│   │   │                         # MarketDepth, TradingPanelTabs, useWatchlist, trading-readiness
│   │   ├── trading, positions, orders, holdings, funds, journal, gym, crypto
│   │   ├── accounts, account-selector, layout, notifications
│   │   └── ui/                   # Radix UI wrappers (button, dialog, select, …)
│   ├── contexts/                 # auth-context, account-context, trading-data-context, theme-context
│   ├── hooks/                    # useAccountCardData, useMediaQuery
│   ├── lib/
│   │   ├── api.ts                # Centralized axios client (token refresh, interceptors)
│   │   ├── binance-websocket.ts  # Shared Binance ticker socket (reconnect + silence watchdog)
│   │   ├── upstox-websocket.ts   # Upstox market-data feed client
│   │   ├── chart-cache.ts        # IndexedDB candle cache
│   │   └── format-utils.ts, constants.ts, …
│   └── __tests__/                # Vitest setup, MSW handlers, render helpers
├── e2e/                          # Playwright tests
├── public/                       # Static assets, PWA service worker
├── next.config.ts
├── postcss.config.mjs            # @tailwindcss/postcss
└── package.json
```

Tailwind 4 is configured CSS-first in `src/app/globals.css` (`@import "tailwindcss"` and `@theme`); there is no `tailwind.config.ts`.

## Key Technologies

- **Framework**: Next.js 16.4 with App Router, React 19.3
- **Styling**: Tailwind CSS 4, Radix UI, Lucide React 1.x icons
- **State**: React Context API (auth, accounts, trading data, theme)
- **HTTP Client**: Axios with token refresh interceptor
- **Charts**: TradingView Lightweight Charts 5
- **Data Tables**: TanStack React Table 8
- **Language**: TypeScript 6
- **Testing**: Vitest 3, Testing Library, jest-dom 8, MSW 2 (MSW 3 is blocked under jsdom); Playwright

## Architecture Notes

### Centralized API Client
All API calls, including chart data, go through `src/lib/api.ts`, a single axios instance with:
- Base URL proxying to `/api` (or `NEXT_PUBLIC_API_URL` for non-local backends)
- Bearer token from `localStorage`, plus a refresh interceptor (401 → refresh → retry)
- Request queuing during token refresh to prevent races

The only exception is the journal's Server-Sent Events stream, which uses `EventSource` with a `?token=` query parameter.

### State Management
- **AuthContext** (`useAuth`): user login state and tokens
- **AccountContext** (`useAccount`): active account and account list. References stay stable during background refreshes.
- **TradingDataContext** (`useTradingData`): positions, orders, funds and symbol rules for the selected account and active symbol. Each request is tagged with its scope; late responses for a previous account or symbol are dropped. After a mutation, use `refreshAll({ force: true })`. `dataScope` feeds the order form's readiness gate.

### Offline Support
Candles are cached in IndexedDB (`chart-cache.ts`). The PWA service worker enables home-screen installation.

## Development Workflow

```bash
pnpm type-check   # tsc --noEmit
pnpm test         # vitest run
pnpm lint         # eslint (flat config: eslint-config-next)
pnpm build        # next build: run for styling/routing/config changes
pnpm test:e2e     # playwright
```

Add components in `src/components/<feature>/`, shared state in `src/contexts/`, and routes in `src/app/`. Ship fixes with a regression test, and mock the API shape the backend actually returns. See the [agent handbook](../AGENTS.md).

## Documentation

- [Root README](../README.md): project overview and setup
- [Agent handbook](../AGENTS.md): conventions
- [Backend API Reference](../web-server/README.md)
- [Architecture Guide](../docs/ARCHITECTURE.md): system design, Terminal data flow, WebSocket services
- [Terminal audit](../docs/TERMINAL_AUDIT.md)
- [Roadmap](../docs/ROADMAP.md) · [Backlog](../docs/BACKLOG.md)
