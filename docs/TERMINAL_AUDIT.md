# Terminal Page Audit — 2026-11-28

Scope: the `/terminal` route (`ui/src/app/(routes)/terminal/page.tsx`) and everything it renders or calls:

| Area | Files |
|---|---|
| Order entry | `ui/src/components/watchlist/TradingWindow.tsx` |
| Positions / orders / funds | `TradingPanelTabs.tsx`, `ui/src/contexts/trading-data-context.tsx` |
| Charts & market feeds | `MultiTimeframeChart.tsx`, `MarketDepth.tsx`, `ui/src/lib/{chart-cache,binance-websocket,upstox-websocket}.ts` |
| Watchlist shell | `Watchlist.tsx`, `useWatchlist.ts`, `SymbolSearchModal.tsx`, `WatchlistItemRow.tsx`, `WatchlistContextMenu.tsx`, `account-context.tsx` |
| Backend touched | `web-server/src/routes/{orders,trading,positions,funds,watchlist,search,historical-data,upstox}.ts`, `binance-futures-order.service.ts`, `binance-futures.service.ts`, `auth-middleware.ts` |

**Related:** [TERMINAL_PRODUCT_AUDIT.md](TERMINAL_PRODUCT_AUDIT.md) is a separate product audit of the same page (IDs `T-xx`, backlog BG-031–034), developed in parallel on `origin/development`. This audit's backlog items are BG-035–047.

**Verification:** every finding was traced through the code. Findings marked ✔ were also re-checked by hand against the source. **PLAUSIBLE** means the code path is real, but the impact depends on how the exchange or runtime behaves, and that wasn't checked live.

**Status legend:** 🟥 Open · 🟨 In progress · ✅ Fixed

**Current status (2026-11-29):** 52 of 57 findings fixed, 1 partly fixed, 4 open.

- **Open:** TA-028 (selected symbol after switching to an account with an empty watchlist), TA-053 (minor chart issues), TA-060 and TA-065 (Upstox order placement and instrument keys, BG-040).
- **Partly fixed:** TA-063 (Upstox feed). The instrument-key fallback is still open.
- **Action items for deployers:** see the credential note and the TA-072 deploy note under the progress log.
- **Dependency upgrades:** done except msw 3 and TypeScript 7 (see the watch-list at the end).

---

## 0. Build blocker (uncommitted working tree)

| ID | Finding | Status |
|---|---|---|
| **TA-000** ✔ | A half-applied find/replace added the new line in 8 files but never removed the old one. Results: duplicate class fields (`binance-websocket.ts`, `binance-price-service.ts`, `binance-order-monitor.ts`), a broken ternary `? a ? b : c` (`MarketDepth.tsx:166`, `binance-service.ts:217`), a redeclared `const wsUrl` (`BinanceClient.ts`), candle fetching started twice (`BinanceClient.ts`, both `setTimeout` and `waitForData`), an unreachable `return` (`trading.ts`), and a duplicated sentence in `ARCHITECTURE.md`. `npm run type-check` fails in **both** packages. | ✅ |

---

## 1. Critical — wrong orders or wrong data

| ID | Finding | Location | Status |
|---|---|---|---|
| **TA-001** ✔ | **Quantity carries over across symbol switches.** It is stored in base units. The symbol-change reset effect never touches `quantity`, and the size-% effect is blocked by the `lastAppliedPercentage` guard. So 1.5 ETH (~$4.5k) becomes 1.5 BTC (~$150k). The old symbol's SL/TP can also carry over. | `TradingWindow.tsx:236-252`, `:1098` | ✅ |
| **TA-002** ✔ | **A `/trading/summary` cache hit returns `{}`.** The server caches a *Promise* and passes it straight to `res.json`. Any refresh within 10s, or a second tab, shows "No open positions" and default tick/step sizes. | `web-server/src/routes/trading.ts:52-58` | ✅ |
| **TA-003** ✔ | **Account switch can show and act on the previous account's positions.** `refreshAll` returns early while a fetch is in flight or within 1s of the last one, and responses aren't checked against the current account. Close / Close All then send account B with account A's symbol and qty. The stale data is also saved under B's localStorage key. | `trading-data-context.tsx:797-798`, `:698-715` | ✅ |
| **TA-004** ✔ | **The futures order book is a random mock presented as live.** The USD-M `@depth20` stream sends `b`/`a`, but the code checks `bids`/`asks`. The "(mock)" label is hidden while the socket is open, and clicking a row fills a made-up price. | `MarketDepth.tsx:258` | ✅ |
| **TA-005** ✔ | **Charts freeze or go blank once any per-chart timeframe override is saved.** The init effect and the timeframe-reload effect share `runIdRef`. Reload bumps it synchronously, so init always bails, `loadedSymbolRef` is never set, and live updates stay off. On symbol switch, reload calls `setData` on charts that were already removed. | `MultiTimeframeChart.tsx:1161`, `:1281`, `:1399` | ✅ |

## 2. High — stop-loss safety net

| ID | Finding | Location | Status |
|---|---|---|---|
| **TA-010** ✔ | **The SL is never checked against the entry side.** Submit only checks `stopLoss > 0`. After a Buy→Sell flip the SL stays below the price. The entry order is placed, the SL is rejected by the backend, and the position has no stop. The "Invalid TP" message is shown but doesn't block submit. | `TradingWindow.tsx:1147`, `:1011`, `:1973` | ✅ |
| **TA-011** ✔ | **Retry SL/TP always fails for MARKET entries.** It sends `quantity: undefined, closePosition: true` with no futures fields. The route treats it as spot (400 "Unsupported order type"), or `roundToPrecision(undefined)` throws (500). The UI shows a generic axios message instead of the server's error text. | `TradingWindow.tsx:1353-1355`, `orders.ts:141-145`, `binance-futures-order.service.ts:195` | ✅ |
| **TA-012** | **Spot accounts drop the mandatory SL/TP** without any warning, and the UI reports success. | `orders.ts:187-233` | ✅ |
| **TA-013** | **Old SL/TP orders are never cancelled.** The cancellation filters algo orders on `type` instead of `orderType`, so old stops pile up. For non-algo orders, cancellation runs *before* the new SL/TP is validated, so an invalid new SL removes the existing stop. It also cancels the TP when no new TP was sent. | `binance-futures.service.ts:465`, `binance-futures-order.service.ts:343-405` | ✅ |
| **TA-014** | **`lastPrice` is set to the entry price and never updated.** SL/TP checks therefore compare against entry: a long in profit can't move its SL to break-even. The LIMIT-close price also defaults to entry. | `TradingPanelTabs.tsx:401`, `:337-354`, `:638` | ✅ |
| **TA-015** | **Stop Market and Take Profit Mkt have no trigger-price input.** `stopPrice` is sent as NaN, and TP-market sends no trigger price at all. | `TradingWindow.tsx:2021-2022`, `:1210-1212` | ✅ |
| **TA-016** | **Symbol info and leverage go stale after a symbol switch,** because of the refresh throttle in TA-003. If a leverage above the symbol's maximum is sent and Binance rejects it, the backend logs and continues, so the order fills at the account's existing leverage. | `trading-data-context.tsx:797`, `TradingWindow.tsx:465-502`, `binance-futures-order.service.ts:190` | ✅ |
| **TA-017** | **First-mount quantity is sized from a fake $1000 balance at 1x,** then locked in by the guard. Later leverage changes never resize it. | `TradingWindow.tsx:1095-1118` | ✅ |
| **TA-018** | **Reduce-only/closing orders still require a new SL.** This can leave an orphaned `closePosition` stop behind, or trigger a spurious `sl_failed`. (PLAUSIBLE) | `TradingWindow.tsx:1147` | ✅ |

## 3. High — data sync and watchlist

| ID | Finding | Location | Status |
|---|---|---|---|
| **TA-020** ✔ | **Removing a symbol is never saved.** The POST body has no `symbol`, so the server returns 400, and `res.ok` is never checked. The unit test asserts the broken body. | `useWatchlist.ts:653-657`, `watchlist.ts:242-250`, `useWatchlist.test.tsx:135-174` | ✅ |
| **TA-021** | **The selected watchlist id is not reset on account switch.** Binance→Upstox keeps `"system-binance-futures"`, so every add returns 500. Between two Binance accounts, account A's custom list loads under B, because the server checks only `userId`. | `useWatchlist.ts:197-262`, `watchlist.ts:105,134` | ✅ |
| **TA-022** | **Symbols added during the session get a no-op price callback,** so their price stays at 0. | `useWatchlist.ts:598`, `binance-websocket.ts:299-304` | ✅ |
| **TA-023** | **Two `TradingWindow` instances are always mounted** (desktop and mobile, hidden only with CSS). This doubles polling, sockets, chart fetches and history requests. | `Watchlist.tsx:415-479` | ✅ |
| **TA-024** | **Every watchlist load replaces the whole terminal with a skeleton.** This unmounts TradingWindow, loses form and chart state, and on mobile shows a blank screen. | `Watchlist.tsx:67-124`, `useWatchlist.ts:194` | ✅ |
| **TA-025** | **The panel is not refreshed after close, cancel or SL/TP changes.** The throttle and three cache layers (5s client, 2–5s promise, 10s server) serve stale data marked as fresh until the 60s poll. | `TradingPanelTabs.tsx:383,584,754,789` | ✅ |
| **TA-026** | **Watchlist fetches run twice on mount and have no stale-response guard.** A late response for account A can overwrite B. | `useWatchlist.ts:197-400` | ✅ |
| **TA-027** | **The WebSocket disconnect flag lags one run behind.** As a result the Binance `!ticker@arr` socket leaks when switching to Upstox, and switching segments keeps the old socket. Callbacks pile up because `subscribe` never removes them. | `useWatchlist.ts:183,392`, `binance-websocket.ts:58-60,217-232` | ✅ |
| **TA-028** | **The selected symbol can be invalid for the account.** This happens with an empty watchlist or while loading. `lastSelectedSymbol` is stored globally, not per account. Clicking a position symbol that isn't in the list snaps the selection back. | `useWatchlist.ts:36,144-161` | 🟥 |
| **TA-029** | **Client and server disagree on the watchlist response shape.** The client reads `watchlist.id/name`; the server sends `watchlistId/watchlistName`. Tests mock the wrong shape. | `useWatchlist.ts:226,264`, `watchlist.ts:181` | ✅ |
| **TA-030** | **Fetch errors are hidden.** The panel ignores the context's `error`, `lastRefresh` and `loading`. On Upstox, backend errors come back as `success: true, data: []`, so an outage looks like an empty account. | `TradingPanelTabs.tsx:107-112`, `orders.ts:28-34`, `positions.ts:58-65` | ✅ |
| **TA-031** | **Cancel order has no confirmation, no pending state and no error message.** | `TradingPanelTabs.tsx:574-588` | ✅ |
| **TA-032** | **Close and SL/TP qty inputs are keyed by symbol only and never re-synced.** In hedge mode, LONG and SHORT positions share the same inputs. | `TradingPanelTabs.tsx:633-648`, `:256-265` | ✅ |
| **TA-033** | **Close All stops at the first failure** without reporting which positions were already closed. | `TradingPanelTabs.tsx:775-796` | ✅ |
| **TA-034** | **Order-history responses aren't checked against the current account.** A late response can overwrite another account's history. | `TradingPanelTabs.tsx:436-545` | ✅ |
| **TA-035** | **Dust positions can't be closed.** The min-notional check is applied to reduce-only orders, which Binance exempts. (PLAUSIBLE) | `binance-futures-order.service.ts:216-246` | ✅ |
| **TA-036** | **SL/TP orders placed with `closePosition` are dropped when orders are normalised,** so their coverage isn't counted and a duplicate SL/TP is allowed. (PLAUSIBLE) | `trading.ts:124-140`, `orders.ts:60-72` | ✅ |

## 4. Charts and market feeds

| ID | Finding | Location | Status |
|---|---|---|---|
| **TA-040** | **The order book isn't cleared on symbol switch.** The previous symbol's levels stay on screen and remain clickable, and can be shown indefinitely if the new stream is silent. | `MarketDepth.tsx:84-89,316-332` | ✅ |
| **TA-041** | **The order-book socket has no reconnect.** | `MarketDepth.tsx:293-307` | ✅ |
| **TA-042** | **Order-book grouping breaks for tick sizes ≥10** (groups by NaN), and asks are rounded down like bids, which crosses the book. | `MarketDepth.tsx:36-38` | ✅ |
| **TA-043** | **The backend candle cache stores the still-forming candle as final.** The cached, frozen last candle is then served to 1m candle-close refreshes and to history loads. | `historical-data.ts:208-222,281-288` | ✅ |
| **TA-044** | **History loads can stitch on an older, disconnected block of cached candles.** No gap check is made between the cache and `toDate`, so days can silently disappear. | `historical-data.ts:139,191-202` | ✅ |
| **TA-045** | **Live-candle bucketing uses fixed UTC epochs.** This is wrong for 1w (Binance weeks open on Monday), 1M, and all Upstox IST sessions. | `MultiTimeframeChart.tsx:194,321,352` | ✅ |
| **TA-046** | **Every candle close re-fetches every chart** and snaps them all back to the present. | `MultiTimeframeChart.tsx:1126-1145` | ✅ |
| **TA-047** | **A late `loadMoreHistory` response can be applied to a chart after its timeframe changed.** The symbol guard compares two values from the same closure, so it never fails. | `MultiTimeframeChart.tsx:999-1059` | ✅ |
| **TA-048** | **With the 2000-candle cap, a history page is discarded right after it's fetched,** and the view jumps. | `MultiTimeframeChart.tsx:1040-1059` | ✅ |
| **TA-049** | **The loading spinner gets stuck** when the user presses Refresh or changes a timeframe during the initial load. | `MultiTimeframeChart.tsx:501,1265` | ✅ |
| **TA-050** | **The Binance ticker gives up after 5 tries (~15s).** If the first connect fails, callbacks are never registered. No stale-feed indicator exists anywhere. | `binance-websocket.ts:31,252-263`, `useWatchlist.ts:330-357` | ✅ |
| **TA-051** | **Chart fetches bypass the `api` client's token refresh.** They use raw `fetch` with the localStorage token. | `MultiTimeframeChart.tsx:842,947` | ✅ |
| **TA-052** | **The backend candle cache has no testnet key and no row limit** for queries starting at 0. | `historical-data.ts` | ✅ |
| **TA-053** | **Minor chart issues:** no ResizeObserver; charts built twice on mount; the countdown interval is rebuilt on every price tick; `chart-cache.ts` promises escape its try/catch. | various | 🟥 |

## 5. Upstox on the terminal is non-functional

| ID | Finding | Status |
|---|---|---|
| **TA-060** | **Order bodies are Binance-shaped and passed straight to `placeOrder`.** Place, close, SL and TP all fail. | 🟥 |
| **TA-061** | **Orders are mapped from the wrong fields** (`id`/`side`/`type` become `''`). All day orders are listed regardless of status, and cancel calls `DELETE /orders/` with an empty id. | ✅ |
| **TA-062** | **Funds read the wrong fields** and always show 0. | ✅ |
| **TA-063** | **The live feed's `/authorize` call has no auth header** and retries forever. Quotes are POSTed to a GET route. Instrument keys fall back to `NSE_EQ\|SYMBOL`, which is invalid. | 🟨 |
| **TA-064** | **Interval substitution is wrong.** For example, "1M" lowercases to "1m" and returns 1-minute candles. `toDate` is sent as an ISO datetime, but the API expects `YYYY-MM-DD`. | ✅ |
| **TA-065** | **Add-symbol drops `instrument_key`.** The same symbol on NSE and BSE collides. | 🟥 |

Recommendation: hide Upstox on the terminal until it's addressed as its own project.

## 6. Security

| ID | Finding | Location | Status |
|---|---|---|---|
| **TA-070** ✔ | **`GET /api/search/symbols` has no auth and no rate limit.** Every call downloads Binance **spot** `exchangeInfo` (weight 20, several MB) without caching. Anonymous traffic can get the server IP banned by Binance, which would also block trading. The terminal trades futures but is offered spot-only pairs. | `search.ts:93-110` | ✅ |
| **TA-071** | **Access tokens can end up in logs.** `requireAuth` accepts `?token=` on every route, and `morgan("combined")` writes full URLs to the production logs. | `auth-middleware.ts:112`, `server.ts:113` | ✅ |
| **TA-072** | **JWT handling.** `JWT_SECRET` has a hard-coded fallback, and signatures are compared with `!==` instead of a constant-time comparison. | `auth-middleware.ts:9` | ✅ |
| **TA-073** | **Default-watchlist lookups don't filter by `userId`.** The shared demo account id makes this return 403 for other users. | `watchlist.ts:108,209,296` | ✅ |
| **TA-074** | **Watchlist routes don't validate input** (`name`, `marketType`, `symbols[]`). A non-ObjectId id gives 500 instead of 400. | `watchlist.ts` | ✅ |
| ok | `/orders`, `/trading/summary` and `/watchlist` all enforce auth and ownership. The server caches are keyed per account, so no data leaks between users. No XSS was found: symbols are rendered through JSX. | | — |

## 7. Lower priority / maintainability

- TA-080: `TradingWindow.tsx` is 2926 lines, of which about 500 are inline `<style>`. The decimals-from-tick logic is copy-pasted about 9 times.
- TA-081: `any` usages break the AGENTS.md rule: `TradingWindow.tsx:124,1306,1326,1426,2015`, `TradingPanelTabs.tsx:22,364,384,738,755,790`, `trading-data-context.tsx:741-743`, and `watchlist.ts` throughout.
- TA-082: The TradingDataContext value isn't memoised, so every consumer re-renders on each `loading` toggle. `addSymbol`/`removeSymbol` aren't memoised either, which defeats `WatchlistItemRow`'s `memo` on about 500 rows every 500ms.
- TA-083: `WatchlistContextMenu.tsx:170` returns before a hook is called, which breaks the Rules of Hooks.
- TA-084: `SymbolSearchModal.tsx` uses `:global(.dark)` inside a plain `<style>` tag, so dark mode is broken and generic class names leak globally.
- TA-085: `calc(100vh - 3.5rem - 2rem)` ignores the header's 1px border, so the page scrolls by 1px. On mobile it should use `dvh`.
- TA-086: Prices aren't snapped to `tickSize`. Post-order reset hard-codes quantity to `"0.001"`. Default leverage is the symbol's maximum.
- TA-087: Tests mock contracts the server doesn't implement (TA-020, TA-029), and they only cover the happy-path LIMIT order. None of the critical findings are covered.

---

## Progress log

| Date | Items | Change | Tests |
|---|---|---|---|
| 2026-11-28 | TA-000 | Removed the stale line left by each half-applied edit, keeping the intended new Binance routed endpoints (`/public` depth, `/market` tickers, `/private` user data). Candle fetching now starts once, after `waitForData`. | type-check green in both packages |
| 2026-11-28 | TA-002 | A `/trading/summary` cache hit now awaits the cached Promise before responding. | `web-server/src/routes/trading.test.ts` (fails without the fix) |
| 2026-11-28 | TA-001, TA-017 | Symbol/account change clears quantity, stopPrice, SL and TP. The size-% effect is keyed on `symbol \| % \| leverage \| balance-known` instead of % alone, so it resizes on symbol switch, on leverage change, and once the real balance arrives. **Behaviour change:** a manually typed quantity is replaced by the size-% quantity when the symbol or leverage changes. | `TradingWindow.test.tsx` TA-001 |
| 2026-11-28 | TA-010 | New pure `validateSlTpSides()` blocks submits whose SL/TP are on the wrong side of the entry price, have an invalid TP (e.g. negative), or have no live price for a MARKET order. Flipping BUY↔SELL clears SL/TP so the auto-fill re-derives them. | `TradingWindow.test.tsx` TA-010 ×2, `validateSlTpSides` table tests |
| 2026-11-28 | TA-011 | Backend: `closePosition` STOP_MARKET / TAKE_PROFIT_MARKET orders skip quantity rounding and size checks and are sent without a quantity. Other order types are rejected, as is a missing stopPrice. `/orders/place` now infers the futures segment from `closePosition`. Frontend: the retry error shows the server's message; the retry payload is typed (`any` removed). | `binance-futures-order.service.test.ts` ×3, `TradingWindow.test.tsx` TA-011 |

| 2026-11-29 | TA-003 | `trading-data-context` refresh path rewritten. Each request is tagged with `account\|symbol` and a sequence number, and a response is applied only if it is still the latest request for the current selection. Dedupe and throttle now apply per selection, so a switch is never dropped. Account-scoped state is *replaced* on account switch (by that account's cache, or emptied), and localStorage saves are skipped unless the data belongs to the selected account. | `trading-data-context.test.tsx` (late response discarded, cleared on switch) |
| 2026-11-29 | TA-016 | `symbolInfo` is now derived from `{symbol, info}` state and can never describe a symbol other than `activeSymbol`. TradingWindow clamps the selected leverage whenever the exchange maximum drops below it. | `trading-data-context.test.tsx` (symbol switch) |
| 2026-11-29 | TA-025 | New `refreshAll({ force: true })` bypasses the throttle, client caches and the server's 10s cache (`/trading/summary?fresh=1`). It is used after place, close, close-all, cancel and SL/TP, and by the manual Refresh buttons. The server now sends `Cache-Control: private, no-store` instead of `max-age=5`. | `trading-data-context.test.tsx` (forced), `trading.test.ts` (fresh) |
| 2026-11-29 | TA-030 | A failed summary now throws instead of returning empty lists, and rejected promises are no longer re-served from the promise cache. TradingPanelTabs shows a banner with the error and the time of the last good data. | `trading-data-context.test.tsx` (error keeps last good data) |
| 2026-11-29 | TA-031, TA-033 (partial) | Cancel failures now raise an alert, and the list is force-refreshed whether the cancel succeeded or failed. Close All force-refreshes even when it fails part-way. **Still open:** cancel confirmation and a pending state; Close All continuing past failures and reporting which positions closed. | — |
| 2026-11-29 | TA-004, TA-040 | New pure `parseDepthMessage()` accepts both the futures (`b`/`a`) and spot (`bids`/`asks`) shapes. The book and the connected flag are tagged with their stream, so the previous symbol's book is never shown. The placeholder book is labelled ("(mock)" or "(waiting for data)") and its rows are no longer clickable. | `MarketDepth.test.tsx` |
| 2026-11-29 | TA-082 (partial) | The TradingDataContext value and `existingPosition` are memoised. | — |

| 2026-11-29 | TA-070 | `/api/search/*` now requires auth. Binance search uses the shared, cached and rate-limit-scheduled futures `exchangeInfo` (USD-M, `TRADING` contracts only) instead of downloading spot `exchangeInfo` on every request. `market=spot` is still available explicitly and is cached for 1h. Upstream failures return 502 instead of an empty success. The modal uses the authenticated `api` client and ignores out-of-order responses (TA-018 side fix). **Not done:** per-user rate limiting. The caches remove the upstream amplification, but not the request volume. | `search.test.ts` |
| 2026-11-29 | TA-020 | `removeSymbol` calls `DELETE /api/watchlist/symbols?symbol=…`, checks `res.ok`, and rolls back the list, data and selection on failure. The WS unsubscribe happens only after success. The test that asserted the broken POST body was replaced. | `useWatchlist.test.tsx` ×2 |
| 2026-11-29 | TA-073 | The three default-watchlist `findOne` lookups now include `userId`. No unique index conflicts: the model has only non-unique `{userId, accountId[, isDefault]}` indexes. | — |
| 2026-11-29 | TA-023 | New `useMediaQuery` hook (`useSyncExternalStore`, returns `null` until the viewport is known). `Watchlist` mounts exactly one `TradingWindow`, in the visible layout. **Behaviour change:** crossing the `md` breakpoint (e.g. rotating a tablet) remounts the TradingWindow and resets its form. | `Watchlist.test.tsx` ×3 |
| 2026-11-29 | TA-005, TA-049, TA-053 (double build) | `runIdRef` is now owned only by the chart-lifecycle init effect. Data loads into an existing chart (init, expand, per-chart timeframe reload, Refresh) use per-chart load tokens plus `disposed` checks. The reload effect fires only for slots whose timeframe actually changed, and a removed override reverts to that slot's default. Init reads the latest timeframes from a ref. The expand effect waits until init has built the charts, so each chart is built once on mount instead of twice. | `MultiTimeframeChart.test.tsx` ×3 (live updates with a saved override, rebuild on symbol switch, single build) |

| 2026-11-29 | TA-013 | SL/TP are validated against the mark price, and for LIMIT entries also against the limit price, **before** the entry is placed. An invalid stop rejects the whole order ("… Order not placed.") instead of opening an unprotected position. Algo SL/TP lookups use `orderType`. Replacement is now targeted: MARKET entries replace only the existing `closePosition` order of the kind being placed (an SL-only order keeps the existing TP); LIMIT entries cancel nothing; stop *entry* orders and quantity-based stops are never cancelled. **Behaviour change:** a wrong-side SL/TP now fails the request instead of returning a warning. | `binance-futures-order.service.test.ts` ×5 (+1 updated) |
| 2026-11-29 | TA-012 | Decision: fail closed. Binance spot orders carrying SL/TP are rejected with a 400 and are not placed. Plain spot orders still work. **Consequence:** the order form requires an SL, so spot accounts currently can't trade from the terminal. Real spot protection (STOP_LOSS/OCO after fill) is a separate feature. | `orders.test.ts` |

| 2026-11-29 | TA-071 | `?token=` is accepted only on SSE requests (`Accept: text/event-stream`, sent by `EventSource`, which can't set headers). Elsewhere it is ignored, so API clients can't put tokens in URLs. Access logs redact `token`/`access_token`/`refresh_token` query values via a custom morgan `url` token. | `secrets.test.ts` (query tokens, redaction) |
| 2026-11-29 | TA-072 | JWT signatures are compared with `crypto.timingSafeEqual`. `JWT_SECRET` and `SESSION_SECRET` go through `requiredSecret()`: missing in production means the server **refuses to start**, while outside production a dev default is used with a warning. `JWT_SECRET` added (empty) to `.env.example`. `ENCRYPTION_KEY` deliberately only logs a `[SECURITY]` error in production: if prod has been running on the fallback, stored API keys are encrypted with it, so changing keys needs a re-encryption migration. | `secrets.test.ts` |

| 2026-11-29 | TA-043, TA-044, TA-052 | New `lib/candle-cache.ts`, shared by `/api/historical-data` and the gym's `fetchCandles`. **Writes:** only closed candles (Binance `closeTime` < now), stored with `closeTime` and *upserted*, so frozen partial rows are overwritten when the range is re-fetched. **Reads:** the cache is served only when it provably equals the Binance answer: all rows closed and carrying `closeTime`, exactly contiguous (`open === prev.closeTime + 1`), newest row closing at or after `endTime`, and the start edge or a full page covered. Requests reaching the live candle always go to Binance. Queries are bounded to the page limit, and testnet uses its own `marketType` key. **Behaviour change:** the chart's initial load now always fetches from Binance (previously served up to 5 min stale), adding about one klines request (weight ~5) per chart load. Legacy rows without `closeTime` are ignored until re-fetched. | `candle-cache.test.ts` ×12, `historical-data.test.ts` ×3 |

| 2026-11-29 | TA-021, TA-026, TA-029 | `useWatchlist`: the watchlist selection is stored with the account it was made for, and a resolved id never carries into another account. Fetching is keyed on primitives plus a *requested* id (the Binance default is the `system-binance-futures` constant), so mount fetches once instead of twice. Each fetch run is cancelled on cleanup, so a late response for a previous account/list is dropped. The client reads the API's real `watchlistId`/`watchlistName`; test fixtures were fixed to match. | `useWatchlist.test.tsx` ×4 (+1 fixture fix) |
| 2026-11-29 | TA-022, TA-027, TA-050 (partial) | The hook owns its Binance subscriptions. Every symbol, including ones added later, uses one real price handler (no more no-op `addSymbol`), and a run's subscriptions are released on cleanup, so callbacks don't pile up. Subscriptions are registered without waiting for `connect()`, so a failed first connect no longer leaves every symbol without a callback. A separate effect disconnects the socket when account/type/segment changes, replacing the one-run-late flag. **Still open (TA-050):** the client ticker gives up after 5 reconnect attempts and there is no staleness indicator. | `useWatchlist.test.tsx` |

| 2026-11-29 | TA-014 | The context carries the summary's mark price (`markPrice`, from the backend's `lastPrice`). The positions panel validates SL/TP against it, not the entry price; with no mark price it skips the quick check and the exchange validates. | `TradingPanelTabs.test.tsx` ×2 (new harness) |
| 2026-11-29 | TA-032 | Close quantity inputs remember the position size they were seeded from. An untouched input re-seeds when the size changes, and a close larger than the position is capped to it. **Still open:** hedge mode (LONG+SHORT on one symbol) shares inputs; the backend has no `positionSide` support. | `TradingPanelTabs.test.tsx` ×2 |
| 2026-11-29 | TA-036 | Algo-order normalisation in `/trading/summary` and `/orders` keeps `closePosition`/`reduceOnly`, so whole-position stops count as coverage. | `trading.test.ts` |
| 2026-11-29 | TA-041, TA-042 | Fixed upstream in the `MarketDepth` rewrite: reconnect watchdog; grouping without the rounded `1/tickSize` factor, with asks rounded up. | upstream `MarketDepth.test.tsx` |

| 2026-11-29 | TA-015 | Fail closed: Stop Market / Take Profit Mkt are removed from the type selector (and rejected at submit) until the form has a trigger-price input. | `TradingWindow.test.tsx` |
| 2026-11-29 | TA-018 | Reduce-only orders skip the mandatory-SL and SL/TP-side checks and are sent without `stopLoss`/`takeProfit`, so closing a position no longer attaches a new protective stop. | `TradingWindow.test.tsx` |
| 2026-11-29 | TA-034 | Order/trade-history results are applied only if they belong to the newest history request (account + timeframe + page). | `TradingPanelTabs.test.tsx` |
| 2026-11-29 | TA-035 | Reduce-only orders skip the MIN_NOTIONAL check (Binance exempts them), so dust positions can be closed. | `binance-futures-order.service.test.ts` ×2 |

| 2026-11-29 | TA-045 | New `getCandlePeriod()`: weekly candles align to Monday 00:00 UTC, monthly to calendar months; intraday/daily keep epoch alignment. Used for live-candle bucketing and countdowns. (Upstox IST sessions remain part of the Upstox work.) | `MultiTimeframeChart.test.tsx` ×3 |
| 2026-11-29 | TA-046 | A candle close refreshes only the slots whose candle closed. The fresh page is merged into the series (older loaded history is kept), the view is kept unless the user was at the live edge, and the refresh takes a per-chart load token. | `MultiTimeframeChart.test.tsx` (pinned clock) |
| 2026-11-29 | TA-047, TA-048 | `loadMoreHistory` applies a page only if the chart's load token, object and timeframe are unchanged, and merges into the series' current data. At the 2000-candle cap it keeps the newest of the *fetched* candles that fit (adjusting the view by what was kept) and stops paging, instead of discarding the page just fetched. Fixed by code review; the scroll-driven loader isn't covered by the chart stub. | — |

| 2026-11-29 | Upstox, cheap parts (decision: fix the clear-cut bugs, leave order placement) | **TA-063 (partial):** the feed's `/authorize` and quotes calls go through the authenticated `api` client. Quotes is a GET with `instruments` as the route expects, and a plain 401 no longer retries forever. The instrument-key fallback (`NSE_EQ\|SYMBOL`) remains open. **TA-064:** `mapUpstoxInterval` keeps "1M" as month (it was lower-cased to "1m", i.e. 1-minute), and `toUpstoxDate` sends `YYYY-MM-DD` to the historical API. **TA-061:** Upstox orders map `order_id`/`trading_symbol`/`transaction_type`/`order_type`/`trigger_price`/`filled_quantity`, so cancel gets a real id. Statuses are normalised (`trigger pending` → `TRIGGER_PENDING`) and completed/rejected/cancelled orders are not listed. **TA-062:** funds read `funds.availableBalance`/`totalBalance`. **Not verified against a live Upstox account.** TA-060 (order placement) and TA-065 remain open (BG-040). The two feed-client changes are covered by type-check/review only. | `historical-data.test.ts` ×2, `trading-data-context.refresh.test.tsx` |

| 2026-11-29 | TA-050 | The client ticker reconnects forever with exponential backoff (3s → 2 min cap), keeps the testnet flag, and no longer leaves an unhandled rejection. A 60s silence watchdog recycles sockets that are open but deliver no data (matching the server feed). `getLastMessageAt()` is exposed. **Not done:** a visible "prices stale" indicator in the watchlist UI. | `binance-websocket.test.ts` ×3 |
| 2026-11-29 | TA-033 | Close All attempts every position and reports "Closed X of N" with the failed symbols and reasons, then force-refreshes. | `TradingPanelTabs.test.tsx` |
| 2026-11-29 | TA-031 | Cancel asks for confirmation, is disabled while a cancel is in flight, and refuses orders without an id. Failures alert with the server message (since phase 3). | `TradingPanelTabs.test.tsx` |
| 2026-11-29 | TA-074 | Watchlist routes validate `accountId` (string), `watchlistId`/`:id` (ObjectId, so 400 instead of a CastError 500), `marketType` (slug), `symbol` (pattern), `name` (1–50 chars, trimmed) and `symbols[]` (≤500). Symbol items are reduced to the known string fields. | `watchlist.test.ts` ×5 |

| 2026-11-29 | TA-024 | The full skeleton is shown only when there is nothing to show yet, and now renders on mobile (it was `hidden` below `md`). Watchlist switches keep the layout, and therefore the TradingWindow with its form, chart and sockets, mounted, with a progress bar. Account switches still clear the list (so another account's symbols are never shown) and show the skeleton. | `Watchlist.test.tsx` ×2, `useWatchlist.test.tsx` |

| 2026-11-29 | TA-051 | Chart data (`fetchChartData`, `fetchHistoricalData`) goes through the shared `api` client, so an expired token is refreshed and the request retried. The server's error text (e.g. "Rate limited by Binance") is still shown. | `MultiTimeframeChart.test.tsx` (tests moved from `fetch` stubs to `api.get`) |

**Deploy note (TA-072):** before deploying, make sure production sets `JWT_SECRET` and `SESSION_SECRET`, or the server will not start. The local `.env` does not set `JWT_SECRET`. If production didn't either, every access token so far was signed with a secret that is in the repository, so anyone could have forged a token for any user. Treat that as a possible exposure. Rotating `JWT_SECRET` only invalidates 30-minute access tokens; refresh tokens are random values stored in the DB, so sessions recover on the next refresh.

**Credential leak at rest (found during the Mongoose 9 migration, fixed 2026-11-29):** the account `findOneAndUpdate` hook only encrypted `$set` fields whenever `$set` existed. The timestamps plugin always adds `$set: { updatedAt }` first, so editing an account's apiKey/apiSecret via `PUT/PATCH /api/accounts/:id` (`updateAccount` sends them top-level) stored them **in plaintext**. Reads still worked, because decryption only touches encrypted-looking values. Fixed in "encrypt account credentials on every update path". **Action needed:** run `node scripts/reencrypt-account-credentials.cjs` in `web-server/` (after `pnpm build`, with the production `MONGODB_URI`/`ENCRYPTION_KEY`) to list affected accounts, then add `--apply` to re-encrypt them. Treat keys that sat in plaintext as exposed to anyone with database or backup access; consider rotating them with the exchange.

**Side finding:** `encryption.ts` uses AES-256-**CBC** without authentication, while AGENTS.md states AES-256-GCM. Moving to GCM needs the same re-encryption migration as rotating `ENCRYPTION_KEY`, so the two should be done together (BG-043).

### Reconciliation with upstream (rebase onto `origin/development`, 2026-11-29)

Upstream had fixed several of the same findings independently. The rebase kept upstream's implementation where it covered the finding, and re-applied only what upstream lacked:

- **TA-000, TA-002:** upstream had the same fixes (including `await cached`). Upstream keeps the 5s candle-fetch timer (now cancellable) instead of `waitForData`. This branch additionally moves the client futures ticker (`binance-websocket.ts`) to `/market/ws` (consistent with `docs/BINANCE_MARKET_FEEDS.md`) and the user-data streams to `/private`. These two are not yet verified against Binance.
- **TA-001, TA-017:** upstream's sizing key (`account:symbol:%:balance:leverage:stepSize`) and its verified-funds readiness gate replace this branch's key. The $1000 fallback is gone upstream. Clearing quantity/SL/TP on symbol switch is kept from this branch.
- **TA-010:** upstream added entry-price, leverage-cap, available-funds and TP-validity checks. `validateSlTpSides` runs after them.
- **TA-003:** upstream's scope guard (`currentScope` + per-scope dedupe + `dataScope`/`asOf`) is the base. Kept from this branch: forced refresh (`refreshAll({ force })`, `fresh=1`), a per-scope request sequence, replacing state on account switch, the save guard, error surfacing on a failed summary, and the memoised context value. The symbol-tagged `symbolInfo` derivation was dropped; upstream's readiness gate refuses to trade on another symbol's rules. Tests: upstream's `trading-data-context.test.tsx` plus `trading-data-context.refresh.test.tsx`.
- **TA-004, TA-040, TA-041:** fully superseded by upstream's `MarketDepth` rewrite (futures `b`/`a` parsing, remount per stream key, no mock book, reconnect watchdog). This branch's commit was dropped, and `parseDepthMessage` no longer exists.

Every regression test above was mutation-checked: it fails when its fix is reverted.

## Root causes

1. **No stale-response guards.** Async results aren't tagged with the account or symbol they were requested for, and state isn't cleared when those change. This causes TA-003, TA-016, TA-026, TA-034, TA-040 and TA-047.
2. **Effects that interact, each with a "run once" guard.** Derived order state (qty, SL/TP, leverage) leaks from a previous symbol, side or balance: TA-001, TA-005, TA-010, TA-017.
3. **Contract drift between client and server, hidden by mocks.** TA-011, TA-020, TA-029 and TA-060–065.
4. **The backend candle cache treats the still-forming candle as final.** TA-043 and TA-044.

## Fix plan

| Phase | Items | Status |
|---|---|---|
| 1 — Build green | TA-000 | ✅ |
| 2 — Money at risk | TA-001, TA-010, TA-011 (+ regression tests) | ✅ |
| 3 — Data correctness | TA-002, TA-003, TA-004, then one guarded refresh path in `trading-data-context` (request tagging, cache bypass after changes, error surfacing) covering TA-016, TA-025 and TA-030 | ✅ |
| 4 — Visible breakage | TA-005, TA-020, TA-070, TA-023 | ✅ |
| 5 — Rest of §2–4 | by severity | ✅ except TA-028, TA-053 |
| 6 — Upstox | §5, as its own project | 🟨 clear-cut fixes done; BG-040 |

---

## Dependency upgrade watch-list

`npm outdated` snapshot taken 2026-11-28. Node runtime is **v23.11.0**, an odd-numbered release that is past end-of-life. Move to an active LTS line and pin it with `.nvmrc` and `engines` (web-server currently allows `>=18`).

### Safe within current majors (do first, low risk)

| Package | Current → Latest | Notes |
|---|---|---|
| `next` / `eslint-config-next` | 16.1.2 → 16.4.6 | Pinned exactly. Bump both together. |
| `react` / `react-dom` / `@types/react*` | 19.2.3 → 19.3.x | Pinned exactly. |
| `lightweight-charts` | 5.2.0 → 5.3.0 | Touches TA-005 and TA-045–049. Re-test charts after the bump. |
| `@radix-ui/*` | various minors | |
| `axios` | 1.18.1 → 1.21.1 (both packages) | |
| `ws`, `@types/ws`, `morgan`, `compression`, `node-cron`, `upstox-js-sdk` (2.29 → 2.32) | patch/minor | Check `upstox-js-sdk` alongside §5. |
| `mongoose` | 8.24.1 → 8.24.11 | Patch within 8.x. |
| test tooling: `@playwright/test`, `@testing-library/*`, `@vitejs/plugin-react`, `postcss`, `autoprefixer`, `tailwind-merge`, `protobufjs` (ui 8.x) | minor | |

**Status 2026-11-29:** the "safe within current majors" tier is done.
- UI: `pnpm update` (Radix, axios 1.21, lightweight-charts 5.3, protobufjs 8.8, testing tools, eslint 9.39, TS 5.9.3, vitest 3.2.7), then Next 16.4.6 + React 19.3.1 + eslint-config-next 16.4.6.
- Backend: `pnpm update` (axios, ws, mongoose 8.24.11, express 4.22.3, morgan, compression, node-cron, upstox-js-sdk 2.32, @google/genai 2.32).
- Each step passed type-check, tests and the production build (`next build` / `tsc`).
- Lint error counts are unchanged. eslint-config-next 16.4 adds 10 warnings (`@next/next/no-location-assign-relative-destination`) on existing code.
- After the Next bump, delete the git-ignored `.next/dev` once: stale route types written by the old dev server break type-check.
- Node is still v23.11 (EOL); moving to an active LTS is pending.

### Major upgrades: each needs its own change

| Package | Current → Latest | What to watch for |
|---|---|---|
| `express` + `@types/express` | 4.22 → 5.3 | Express 5 forwards rejected promises from async handlers to the error handler natively, so `asyncHandler` becomes optional. `req.query` becomes a read-only getter; check for code that mutates it. Route path syntax changes: wildcards need names and optional-param syntax differs. Some deprecated `res` signatures are removed. Upgrade after the backend fixes here, so the two changes aren't mixed. |
| `mongoose` | 8 → 9 | Read the migration guide. Re-test the `insertMany({ordered:false})` duplicate handling in `historical-data.ts` (TA-043). |
| `typescript` | 5.9 → 7.0 (both) | Major compiler change. Upgrade separately, after `type-check` is green on 5.9. |
| `tailwindcss` | 3.4 → 4.x | CSS-first config and a new engine. This is a migration project; use the official upgrade tool. |
| `eslint` (web-server) + `@typescript-eslint/*` | 8 / 7 → 9 / 8 | Requires moving to flat config. The UI already uses eslint 9. |
| `lucide-react` | 0.562 → 1.x | 1.0 renamed and removed some icons. Grep the icon imports. |
| `msw` | 2 → 3 | Affects the test harness from BG-015. Upgrade together with the TA-087 test fixes. |
| `@testing-library/jest-dom` | 6 → 8 | Check the matcher setup in `vitest` config. |
| `@tanstack/react-table` | 8 → 9 | API changes. Used outside the terminal. |
| `helmet` 7 → 8, `dotenv` 16 → 18, `web-push` 3 → 4, `@types/node` 20 → current LTS | | Check the defaults each one changes (CSP headers, dotenv logging). |
| `protobufjs` (web-server) | 7 → 8 | The UI is already on 8. |

**Note:** npm reports `jsdom` "latest" as 27.0.1, which is *older* than the installed 29.1.1. Leave it as is.

**Major upgrades status (2026-11-29)**, one commit each, all with type-check, tests and build green:

| Upgrade | Status | Notes |
|---|---|---|
| Node 24 LTS | ✅ | `.nvmrc`, `engines >=24`, `@types/node` 24. The self-hosted prod server must have Node 24 installed before deploy. |
| Express 5 | ✅ | `routeParam()` helper for the `string \| string[]` param types. `defaultEmptyBody` middleware restores `req.body = {}`. Route-registration and HTTP tests added. `@types/express` 5 enforced via a pnpm override. |
| Mongoose 9 | ✅ | Pre hooks without `next`, and `returnDocument`. Found and fixed the plaintext-credential bug along the way; see the credential note above and `scripts/reencrypt-account-credentials.cjs`. |
| ESLint 9 flat config (backend) | ✅ | Same rules; `caughtErrors: "none"` keeps the old behaviour. |
| lucide-react 1.x | ✅ | No icon renames needed (old names are aliases). |
| jest-dom 8 | ✅ | |
| msw 3 | ⏸ deferred | Under jsdom, msw 3's fetch interceptor rejects jsdom's `AbortSignal` ("Expected signal to be an instance of AbortSignal"), so nothing is intercepted. Stay on 2.15. |
| Tailwind 4 | ✅ | Official upgrade tool, plus a revert of 18 false `variant="outline"` → `"outline-solid"` rewrites. Border-colour and button-cursor compatibility layers added. **Needs a visual check in a browser.** |
| TypeScript 7 | ⏸ deferred → **TS 6.0.3** | TS 7 drops the classic compiler API that typescript-eslint, ts-node-dev and Next's type-check use. On TS 6 the backend keeps node10 resolution via `ignoreDeprecations`. Moving to node16/nodenext (dynamic `import()` and ESM interop, e.g. `@google/genai`) is the prerequisite for TS 7. |

Not yet done (not in the agreed list): helmet 8, dotenv 18, web-push 4, protobufjs 8 (backend), @google/genai 3, vitest 5, ESLint 10, @tanstack/react-table 9; plus the 10 new `@next/next/no-location-assign-relative-destination` warnings.

### Ordering rules

1. Get type-check and tests green first (TA-000). Never upgrade on a red build.
2. Do one major per commit or PR, and run `type-check`, `lint` and tests after each.
3. Don't bump `lightweight-charts` and `express` in the same change as the terminal fixes that touch the same code. Keep the bisect surface small.
4. Fixes written in this audit should avoid patterns that the majors above remove: mutating `req.query`, unnamed wildcard routes, and lucide icon names that 1.0 removed.
