# Spikey Coins - Product Backlog

This backlog lists prioritized engineering tasks, bugs, and feature requests.

**Current focus: Market Watch.** Remaining Terminal work (BG-031–BG-034)
is deferred until explicitly resumed. Deferral does not remove its safety
priority or imply that the live-order journey is release-ready.

---

## 🔴 High Priority

| ID | Category | Task Description | Target Component | Status |
|---|---|---|---|---|
| **BG-001** | Security | Encrypt all stored API keys & secrets in MongoDB. Implemented with AES-256-CBC (no auth tag); a November 2026 fix covers update paths too. GCM migration: BG-043. | `web-server` / Database | ✅ Done |
| **BG-002** | Execution | Trailing Stop Loss support: wire native `TRAILING_STOP_MARKET` (`POST /fapi/v1/algoOrder`, `callbackRate` / `activationPrice`) for Binance USD-M Futures; custom server-side tracking only needed for Spot/Upstox or rule-based trailing. | `web-server` / `ui` | 🟥 To Do |
| **BG-003** | Execution | Build external webhook trade execution endpoint (for TradingView alerts integration). | `web-server` / `routes` | 🟥 To Do |
| **BG-004** | UI/UX | Persist user sorting preferences in the Screener across browser refreshes. | `ui` / Screener | 🟥 To Do |
| **BG-005** | Performance| Implement connection heartbeat monitoring for Upstox WebSocket streams. | `web-server` / WebSocket | 🟥 To Do |
| **BG-017** | Security | Tighten CORS: replace the `*.vercel.app` wildcard origin with an explicit allow-list. Deferred from the Sprint-0 audit. See [sprint-1-iteration-1.md](sprints/sprint-1-iteration-1.md). | `web-server` / config | ✅ Done |
| **BG-018** | Security | Auth-route ownership checks — verify the authenticated user owns the `accountId` they act on. Already enforced by `requireAccountAccess` (`auth-middleware.ts`) across account routes + inline in `historical-data.ts`; confirmed during Sprint-1 planning. | `web-server` / `routes` | ✅ Done |
| **BG-031** | Reliability | Load fresh selected-instrument quotes independently of watchlist membership; explicitly handle missing/stale quotes. Audit T-03. | `ui` / Terminal feeds | ⏸ Deferred — Market Watch focus |
| **BG-032** | Execution Safety | Bind in-flight submissions and SL/TP recovery to the originating account, instrument and order; safely handle switches, late responses and partial failures. Audit T-05. | `ui` / Terminal order entry | ⏸ Deferred — Market Watch focus |
| **BG-033** | Execution Safety | Provide verified Spot/Upstox instrument rules and matching funds/venue provenance so their Terminal order forms can safely re-enable. Follow-up to audit T-02. | `ui` / `web-server` / broker adapters | ⏸ Deferred — Market Watch focus |
| **BG-035** | Execution | Terminal audit, money at risk: quantity carries over across symbol switches; SL not checked against entry side; SL/TP retry broken for MARKET entries (TA-001, TA-010, TA-011). See [TERMINAL_AUDIT.md](TERMINAL_AUDIT.md). | `ui` / TradingWindow | ✅ Done |
| **BG-036** | Reliability | Terminal audit, data correctness: `/trading/summary` cache hit returns `{}`; account-switch race in `trading-data-context`; futures order book parsed with the wrong field names (TA-002, TA-003, TA-004). | `ui` / `web-server` | ✅ Done |
| **BG-037** | Execution | Terminal audit, backend SL/TP safety net: spot drops SL/TP; algo-order cancel filter; validate before cancelling (TA-012, TA-013). | `web-server` / orders | ✅ Done |
| **BG-038** | Security | Add auth, rate limiting and caching to `/api/search/symbols`, and use futures `exchangeInfo` (TA-070). Restrict `?token=` to SSE, add constant-time JWT compare, remove the secret fallback (TA-071, TA-072). | `web-server` / routes | ✅ Done (rate limiting split out: see TERMINAL_AUDIT TA-070) |

---

## 🟡 Medium Priority

| ID | Category | Task Description | Target Component | Status |
|---|---|---|---|---|
| **BG-006** | Analytics | Implement automated trade journal syncing to save execution history. | `web-server` / MongoDB | ✅ Done |
| **BG-007** | UI/UX | Integrate standard drawing tools (Trendlines, Fibonacci) into MultiTimeframeChart. | `ui` / Charts | 🟥 To Do |
| **BG-008** | Analytics | Build initial Win Rate / Sharpe Ratio / Process Score calculation modules. | `web-server` / Analytics | ✅ Done |
| **BG-009** | Gym | Support loading multi-day historical data for replay simulation backtesting & methodology trainer. | `web-server` / Gym | ✅ Done |
| **BG-010** | UI/UX | Improve toast notification layout for real-time order fill alerts. | `ui` / Layout | 🟥 To Do |
| **BG-015** | Testing | Add MSW (Mock Service Worker) + a custom RTL `render` wrapper that injects `AuthContext`/`AccountContext`, then write integration tests for `useWatchlist.ts` and the trading cards — the highest-risk, most recently AI-refactored UI paths. See [sprint-0-summary.md](sprints/sprint-0-summary.md). | `ui` / Tests | ✅ Done |
| **BG-016** | Testing | Stand up Vitest for `web-server` and write the first backend test for `binance-futures-order.service.ts` (DI-mocked `BinanceService`). Unblocks BG-014. See [sprint-0-summary.md](sprints/sprint-0-summary.md). | `web-server` / Tests | ✅ Done |
| **BG-019** | Tech Debt | ~~De-duplicate `format-utils` across `ui/` and `web-server/`~~ — Sprint-1 planning confirmed the two files share **zero** functions (UI = display formatters, backend = API normalizers); not actually duplicated. Optional: rename `web-server/format-utils` for clarity. | `ui` / `web-server` | ⬜ Won't Do |
| **BG-020** | Testing | Extend integration tests to the remaining trading cards (`Funds`/`Holdings`/`Positions`) and `AccountSelector` on the MSW + `renderWithProviders` harness built in BG-015. See [sprint-1-iteration-2.md](sprints/sprint-1-iteration-2.md). | `ui` / Tests | ✅ Done |
| **BG-022** | Tech Debt | Dedup the four trading cards' data-fetching into a shared `useAccountCardData` hook (each repeats ~6 `useState` + fetch/401/error machine). See [sprint-1-iteration-1.md](sprints/sprint-1-iteration-1.md). | `ui` / `components` | ✅ Done |
| **BG-023** | Tech Debt | Split the 936-line `auth.ts` into `routes/auth/{user,google,session,upstox,binance}.ts` by concern (behavior-preserving move). See [sprint-1-iteration-2.md](sprints/sprint-1-iteration-2.md). | `web-server` / `routes` | ✅ Done |
| **BG-024** | Tech Debt | Extract a `useTradingWindow` hook from the 2800-line `TradingWindow.tsx` (33 `useState`/11 `useEffect`/31 handlers). Hook and component kept in the same file (deviates from the `useWatchlist` separate-file pattern — see [sprint-2-summary.md](sprints/sprint-2-summary.md)). | `ui` / `components` | ✅ Done |
| **BG-025** | Tech Debt | Reduce `any`-type debt in `binance-futures.service.ts` (33), `upstox-service.ts` (27), `trading.ts` (21). Mechanical `catch (error: any)`/cache-container tier shipped (~30 of 81 — verified via `tsc`, zero new lint issues vs. baseline); remaining signature-level Upstox/Binance shape typing split out as BG-027. See [sprint-1-iteration-3.md](sprints/sprint-1-iteration-3.md). | `web-server` / `lib` | ✅ Done |
| **BG-026** | Tech Debt | Consolidate the repeated "generate access+refresh token → persist `RefreshToken`" sequence (`register`/`login`/google-callback — 3 identical sites in `routes/auth/`) into a shared `issueSession(user)` helper in `auth-middleware.ts`. `/refresh`'s token-rotation path is structurally different (grace-period reuse logic) and stays separate. Tokens return via JSON body or redirect params — no cookies are involved (corrects the original description). See [sprint-2-summary.md](sprints/sprint-2-summary.md). | `web-server` / `routes` | ✅ Done |
| **BG-027** | Tech Debt | Model real Upstox API v2 response/request shapes (funds, positions, holdings, orders, quote/LTP/OHLC, place/modify/cancel-order params, profile, historical candles — ~15 of `upstox-service.ts`'s 27 `any`s) and propagate through `trading.ts`'s consuming `.map`/`.filter` callbacks. The remaining ~9 SDK-boundary `any`s (`upstox-js-sdk` is untyped CommonJS) are out of scope without vendoring SDK type defs. Spun out of BG-025 during iteration-3 planning — too large to bundle with the mechanical tier. See [sprint-2-summary.md](sprints/sprint-2-summary.md). | `web-server` / `lib` | ✅ Done |
| **BG-028** | Testing | Write integration test coverage for `TradingWindow.tsx` (2800 lines, 33 hooks, real order-entry path) capturing its *current* behavior — order placement, validation, leverage, SL/TP, retry-on-fail. 14 tests added (including the "no account selected" branch); safety net for BG-024's extraction. See [sprint-2-summary.md](sprints/sprint-2-summary.md). | `ui` / Tests | ✅ Done |
| **BG-029** | Performance | Implement multi-tenant rate-limit fair-share estimation and caching to prevent user starvation on the shared Binance IP rate-limit budget. | `web-server` / `lib` | 🟥 To Do |
| **BG-034** | UI/UX | Consolidate Terminal into one responsive workspace: eliminate duplicate chart mounts, fix mobile loading and the Brokers link, label liquidation estimates, and improve keyboard controls. See acceptance criteria below; audit T-06–T-09. | `ui` / Terminal | ⏸ Deferred — Market Watch focus |
| **BG-039** | Reliability | Terminal audit, watchlist and charts: removeSymbol never saved, watchlist id leaks across accounts, chart run-id collision, double TradingWindow mount, stale-response guards (TA-005, TA-020–029, TA-040–053). | `ui` / watchlist | 🟨 In Progress (all but TA-028 and TA-053 done) |
| **BG-040** | Integration | Terminal audit: Upstox is non-functional on the terminal (orders, funds, feed, history). Hide it, then rebuild it as its own project (TA-060–065). | `ui` / `web-server` | 🟨 In Progress (feed auth, order/funds mapping and interval/date mapping fixed; order placement TA-060 and instrument keys TA-065 open) |
| **BG-041** | Tech Debt | Dependency upgrades per the watch-list in [TERMINAL_AUDIT.md](TERMINAL_AUDIT.md#dependency-upgrade-watch-list): minors first, then one major per change (Express 5, Mongoose 9, TS 7, Tailwind 4, ESLint 9 flat config for web-server, lucide 1, msw 3). Move Node off EOL v23. | `ui` / `web-server` | 🟨 In Progress (done: in-major updates, Node 24, Express 5, Mongoose 9, ESLint 9 flat config, lucide 1, jest-dom 8, Tailwind 4, TypeScript 6. Blocked: msw 3 (jsdom AbortSignal), TypeScript 7 (see BG-045). Remaining: helmet 8, dotenv 18, web-push 4, protobufjs 8, @google/genai 3, vitest 5, ESLint 10, react-table 9) |
| **BG-042** | Execution | Real stop-loss / take-profit support for Binance **spot** accounts (STOP_LOSS / OCO after fill). Until then spot orders with SL/TP are rejected (TA-012), so spot accounts can't trade from the terminal. Needs live testnet verification. | `web-server` / orders | 🟥 To Do |
| **BG-043** | Security | Encryption-at-rest migration: require `ENCRYPTION_KEY` in production, move `encryption.ts` from AES-256-CBC to authenticated AES-256-GCM (as AGENTS.md already claims), and re-encrypt stored broker API keys. `decrypt()` supports both GCM and legacy CBC; `reencrypt-account-credentials.cjs` supports `OLD_ENCRYPTION_KEY` rotation. See [TERMINAL_AUDIT.md](TERMINAL_AUDIT.md) TA-072. | `web-server` / `lib` | ✅ Done |
| **BG-044** | Security | Per-user rate limiting for `/api/search/symbols` (auth + caching are done; split from BG-038). Implemented via `createRateLimiter` (60 req/min per user). See [TERMINAL_AUDIT.md](TERMINAL_AUDIT.md) TA-070. | `web-server` / routes | ✅ Done |
| **BG-045** | Tech Debt | Prerequisite for TypeScript 7: move `web-server` from node10 to `node16`/`nodenext` module resolution. This changes runtime semantics: dynamic `import()` and ESM-only deps such as `@google/genai`. Also replace `ts-node-dev` and wait for typescript-eslint / Next.js support for the TS 7 API. | `web-server` / build | 🟥 To Do |
| **BG-046** | UI/UX | "Prices stale" indicator on the Terminal, driven by `binanceWebSocketService.getLastMessageAt()` (TA-050 follow-up). | `ui` / Terminal | 🟥 To Do |
| **BG-047** | Tech Debt | Resolve the 10 `@next/next/no-location-assign-relative-destination` warnings introduced by eslint-config-next 16.4. | `ui` / lint | 🟥 To Do |

---

## 🟢 Low Priority

| ID | Category | Task Description | Target Component | Status |
|---|---|---|---|---|
| **BG-011** | Mobile | Setup Capacitor configurations to build initial iOS/Android apps. | `ui` / PWA | 🟥 To Do |
| **BG-012** | Alerts | Add Discord and Telegram notification alerts integration. | `web-server` / Alerts | 🟥 To Do |
| **BG-013** | Integration| Add Angel One (SmartAPI) broker integration to BrokerFactory. | `web-server` / `lib` | 🟥 To Do |
| **BG-014** | Tech Debt | Set up comprehensive unit tests using Vitest for `format-utils` and `BrokerFactory` — unblocked by BG-016. See [sprint-1-iteration-3.md](sprints/sprint-1-iteration-3.md). | `web-server` / Tests | ✅ Done |
| **BG-021** | Tech Debt | Decide whether `scripts/deactivate-kite-accounts.ts` must run against the production DB, then run + retire it. Operational carry-over from Kite removal. Script deleted; stale Kite rows cleaned up manually against the live DB (outside the codebase). See [sprint-1-iteration-3.md](sprints/sprint-1-iteration-3.md). | `scripts` / Database | ✅ Done |
| **BG-030** | Scaling | Implement outbound IP rotation or proxy configuration for Binance API queries to expand rate limits under scale. | `web-server` / `lib` | 🟥 To Do |

---


## Deferred Terminal — Acceptance Criteria

Source: [Terminal product audit](TERMINAL_PRODUCT_AUDIT.md). Verified depth and
funds/readiness safeguards are already implemented; these items cover remaining
work, not a restart of those completed slices.

- **BG-031:** An instrument opened outside the watchlist receives its own
  account/venue/symbol-matched live quote. Missing or stale quotes display an
  explicit unavailable/stale state, not `$0.00`, and cannot authorize
  quote-dependent sizing or submission. Test outages, reconnects and switches.
- **BG-032:** Capture originating account, venue, instrument and order identity.
  Late responses must not alter a different active draft. Track accepted entry
  orders with failed protection; retry only unresolved protection without
  duplicating successful orders. Preserve existing account guards and verify
  account/instrument switches, delayed responses and partial failures using
  mocked order endpoints.
- **BG-033:** Return real broker-specific instrument rules, applicable funds and
  source freshness; never substitute generic exchange defaults. Keep trading
  disabled for unsupported or unverified instruments. Test valid Spot/Upstox
  entry as well as missing rules, zero funds and stale/mismatched responses
  before re-enabling either form.
- **BG-034:** Mount one active chart workspace and subscription set across
  desktop/mobile, preserving the draft during viewport changes. Show mobile
  loading/recovery states, route account setup to `/brokers`, distinguish
  estimated liquidation from broker-reported values, and make instrument/sort
  controls keyboard-operable. Verify mobile and desktop browser journeys.

## ⚙️ How to Add Items
To add items to this backlog:
1. Assign a unique sequential ID (`BG-XXX`).
2. Label the priority correctly:
   - 🔴 **High Priority**: Immediate security issues, connection reliability, or critical UI blocks.
   - 🟡 **Medium Priority**: Core user features, UI improvement suggestions, performance enhancements.
   - 🟢 **Low Priority**: Future roadmap expansions, secondary integrations, non-blocking technical debt.
3. Define the component target (`ui`, `web-server`, `database`, `lib`, etc.) and set status to `To Do`.
