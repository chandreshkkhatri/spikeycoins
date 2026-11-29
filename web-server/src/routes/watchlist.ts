import { Router, Response } from "express";
import Watchlist from "../models/watchlist";
import { BinanceService } from "../lib/binance-service";
import { getInstrumentModel } from "../models/instrument";
import { requireAuth, AuthenticatedRequest } from "../lib/auth-middleware";
import { asyncHandler } from "../lib/async-handler";
import { getAccountById } from "../models/account";
import { demoAccountService } from "../lib/demo-account-service";

const router: Router = Router();

// --- Input validation (TA-074) ---------------------------------------------------------
// Previously nothing was validated: a non-ObjectId watchlistId produced a 500 (CastError),
// query-operator objects reached queries, and arbitrary client objects were stored.
const MARKET_TYPE_RE = /^[a-z0-9-]{1,40}$/;
// Exchange symbols, including Upstox names like "Nifty 50", "M&M", "NSE_EQ|INE002A01018"
const SYMBOL_RE = /^[A-Za-z0-9 &._:|-]{1,64}$/;
const MAX_SYMBOLS = 500;
const SYMBOL_ITEM_FIELDS = ["name", "exchange", "token", "segment", "instrument_type", "isin"] as const;

type SymbolItem = { symbol: string } & Partial<Record<(typeof SYMBOL_ITEM_FIELDS)[number], string>>;

const isObjectIdString = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{24}$/i.test(v);

/** Validate the common identifiers; returns an error message or null. */
function invalidWatchlistInput(src: Record<string, unknown>): string | null {
  if (src.accountId !== undefined && !(typeof src.accountId === "string" && src.accountId.length > 0 && src.accountId.length <= 64)) {
    return "Invalid accountId";
  }
  if (src.watchlistId !== undefined && src.watchlistId !== null && src.watchlistId !== "" && !isObjectIdString(src.watchlistId)) {
    return "Invalid watchlistId";
  }
  if (src.marketType !== undefined && !(typeof src.marketType === "string" && MARKET_TYPE_RE.test(src.marketType))) {
    return "Invalid marketType";
  }
  if (src.symbol !== undefined && !(typeof src.symbol === "string" && SYMBOL_RE.test(src.symbol))) {
    return "Invalid symbol";
  }
  return null;
}

/** Keep only a valid symbol and known string metadata fields from client input. */
function sanitizeSymbolItem(raw: unknown): SymbolItem | null {
  if (typeof raw === "string") return SYMBOL_RE.test(raw) ? { symbol: raw } : null;
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.symbol !== "string" || !SYMBOL_RE.test(obj.symbol)) return null;
  const item: SymbolItem = { symbol: obj.symbol };
  for (const field of SYMBOL_ITEM_FIELDS) {
    const value = obj[field];
    if (typeof value === "string" && value.length <= 128) item[field] = value;
  }
  return item;
}

async function checkAccountAccess(accountId: string, userId: string): Promise<boolean> {
  if (demoAccountService.isDemoAccountId(accountId)) {
    return true;
  }
  const account = await getAccountById(accountId);
  return !!account && account.userId === userId;
}

// All watchlist routes require authentication
router.use(requireAuth);

// GET /api/watchlist - Get watchlists for a user
router.get(
  "/",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const { accountId } = req.query as Record<string, string | undefined>;
    const invalid = invalidWatchlistInput({ accountId });
    if (invalid) return res.status(400).json({ error: invalid });

    if (accountId) {
      const hasAccess = await checkAccountAccess(accountId as string, userId);
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to account" });
      }
    }

    const query: any = { userId };
    if (accountId) {
      query.accountId = accountId;
    }

    const watchlists = await Watchlist.find(query);

    return res.json({
      success: true,
      watchlists,
    });
  })
);

// POST /api/watchlist - Create a new watchlist
router.post(
  "/",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const { accountId, name, marketType, symbols } = req.body;

    if (!accountId || !name || !marketType) {
      return res.status(400).json({
        error: "accountId, name, and marketType are required",
      });
    }
    const invalid = invalidWatchlistInput({ accountId, marketType });
    if (invalid) return res.status(400).json({ error: invalid });
    const trimmedName = typeof name === "string" ? name.trim() : "";
    if (!trimmedName || trimmedName.length > 50) {
      return res.status(400).json({ error: "name must be 1-50 characters" });
    }
    if (symbols !== undefined && (!Array.isArray(symbols) || symbols.length > MAX_SYMBOLS)) {
      return res.status(400).json({ error: `symbols must be an array of at most ${MAX_SYMBOLS}` });
    }
    const cleanSymbols = (symbols || []).map(sanitizeSymbolItem);
    if (cleanSymbols.some((item: SymbolItem | null) => item === null)) {
      return res.status(400).json({ error: "symbols contains an invalid entry" });
    }

    const hasAccess = await checkAccountAccess(accountId as string, userId);
    if (!hasAccess) {
      return res.status(403).json({ error: "Access denied to account" });
    }

    const watchlist = new Watchlist({
      userId,
      accountId,
      name: trimmedName,
      marketType,
      symbols: cleanSymbols,
      isDefault: false,
    });

    await watchlist.save();

    return res.status(201).json({
      success: true,
      watchlist,
    });
  })
);

// GET /api/watchlist/symbols - Get symbols in a watchlist
router.get(
  "/symbols",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const { watchlistId, accountId, marketType, noCreate } = req.query as Record<string, string | undefined>;
    const invalid = invalidWatchlistInput({ watchlistId, accountId, marketType });
    if (invalid) return res.status(400).json({ error: invalid });

    if (accountId) {
      const hasAccess = await checkAccountAccess(accountId as string, userId);
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to account" });
      }
    }

    let watchlist;

    if (watchlistId) {
      // Fetch by watchlist ID
      watchlist = await Watchlist.findById(watchlistId);
    } else if (accountId && marketType) {
      // Fetch default watchlist for account and market type
      watchlist = await Watchlist.findOne({
        // Scope to the caller: account ids like the shared demo account are not per-user,
        // so without userId one user's default list could be matched for another (TA-073).
        userId,
        accountId,
        marketType,
        isDefault: true,
      });

      // If no default watchlist exists and noCreate is not set, create one
      if (!watchlist && noCreate !== "true") {
        watchlist = new Watchlist({
          userId,
          accountId,
          name: "My Watchlist",
          marketType,
          symbols: [],
          isDefault: true,
        });

        await watchlist.save();
      }
    } else {
      return res.status(400).json({
        error: "Either watchlistId or (accountId and marketType) is required",
      });
    }

    // Verify ownership of the watchlist if it exists
    if (watchlist && watchlist.userId !== userId) {
      return res.status(403).json({ error: "Access denied" });
    }

    // If no watchlist found (and noCreate was set), return empty result
    if (!watchlist) {
      // Fetch any existing user watchlists for the dropdown
      const existingWatchlists = await Watchlist.find({
        userId,
        accountId,
      }).select("_id name isDefault");

      return res.json({
        success: true,
        items: [],
        symbols: [],
        watchlistId: null,
        watchlistName: null,
        watchlists: existingWatchlists.map((w) => ({
          id: w._id,
          name: w.name,
          isDefault: w.isDefault,
        })),
      });
    }

    const items = (watchlist.symbols as any[]) || [];
    const symbolsOnly = items
      .map((s: any) => (typeof s === "string" ? s : s?.symbol))
      .filter((s: any) => !!s);

    // Also fetch all watchlists for this user/account to populate the dropdown
    const watchlists = await Watchlist.find({
      userId: watchlist.userId,
      accountId: watchlist.accountId,
    }).select("_id name isDefault");

    const formattedWatchlists = watchlists.map((w) => ({
      id: w._id,
      name: w.name,
      isDefault: w.isDefault,
    }));

    return res.json({
      success: true,
      items,
      symbols: symbolsOnly,
      watchlistId: watchlist._id,
      watchlistName: watchlist.name,
      watchlists: formattedWatchlists,
    });
  })
);

// POST /api/watchlist/symbols - Add a symbol to a watchlist
router.post(
  "/symbols",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const { watchlistId, symbol, accountId, marketType, item } = req.body;
    const invalid = invalidWatchlistInput({ watchlistId, accountId, marketType, symbol });
    if (invalid) return res.status(400).json({ error: invalid });

    if (accountId) {
      const hasAccess = await checkAccountAccess(accountId as string, userId);
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to account" });
      }
    }

    let watchlist;

    if (watchlistId) {
      // Add to specific watchlist
      watchlist = await Watchlist.findById(watchlistId);
    } else if (accountId && marketType) {
      // Add to default watchlist for account and market type
      watchlist = await Watchlist.findOne({
        // Scope to the caller: account ids like the shared demo account are not per-user,
        // so without userId one user's default list could be matched for another (TA-073).
        userId,
        accountId,
        marketType,
        isDefault: true,
      });

      // If no default watchlist exists, create one
      if (!watchlist) {
        watchlist = new Watchlist({
          userId,
          accountId,
          name: "My Watchlist",
          marketType,
          symbols: [],
          isDefault: true,
        });
      }
    } else {
      return res.status(400).json({
        error: "Either watchlistId or (accountId and marketType) is required",
      });
    }

    if (!watchlist) {
      return res.status(404).json({ error: "Watchlist not found" });
    }

    // Verify ownership of the watchlist
    if (watchlist.userId !== userId) {
      return res.status(403).json({ error: "Access denied" });
    }

    // Build the symbol object to store (only validated, known fields)
    const symbolObj = item !== undefined ? sanitizeSymbolItem(item) : sanitizeSymbolItem(symbol);

    if (!symbolObj || !symbolObj.symbol) {
      return res.status(400).json({ error: "symbol is required" });
    }

    // Prevent duplicates
    const exists = (watchlist.symbols as any[]).some((s: any) => {
      if (typeof s === "string") return s === symbolObj.symbol;
      return s?.symbol === symbolObj.symbol;
    });

    if (!exists) {
      (watchlist.symbols as any[]).push(symbolObj);
      await watchlist.save();
    }

    const items = (watchlist.symbols as any[]) || [];
    const symbolsOnly = items
      .map((s: any) => (typeof s === "string" ? s : s?.symbol))
      .filter((s: any) => !!s);

    return res.json({
      success: true,
      watchlist,
      items,
      symbols: symbolsOnly,
    });
  })
);

// DELETE /api/watchlist/symbols - Remove a symbol from watchlist
router.delete(
  "/symbols",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const { watchlistId, symbol, accountId, marketType } = req.query as Record<string, string | undefined>;
    const invalid = invalidWatchlistInput({ watchlistId, accountId, marketType, symbol });
    if (invalid) return res.status(400).json({ error: invalid });

    if (accountId) {
      const hasAccess = await checkAccountAccess(accountId as string, userId);
      if (!hasAccess) {
        return res.status(403).json({ error: "Access denied to account" });
      }
    }

    let watchlist;

    if (watchlistId) {
      watchlist = await Watchlist.findById(watchlistId);
    } else if (accountId && marketType) {
      watchlist = await Watchlist.findOne({
        // Scope to the caller: account ids like the shared demo account are not per-user,
        // so without userId one user's default list could be matched for another (TA-073).
        userId,
        accountId,
        marketType,
        isDefault: true,
      });
    } else {
      return res.status(400).json({
        error: "Either watchlistId or (accountId and marketType) is required",
      });
    }

    if (!watchlist) {
      return res.status(404).json({ error: "Watchlist not found" });
    }

    // Verify ownership of the watchlist
    if (watchlist.userId !== userId) {
      return res.status(403).json({ error: "Access denied" });
    }

    // Remove symbol from list (supports string or object storage)
    watchlist.symbols = (watchlist.symbols as any[]).filter((s: any) => {
      if (typeof s === "string") return s !== symbol;
      return s?.symbol !== symbol;
    });
    await watchlist.save();

    const items = (watchlist.symbols as any[]) || [];
    const symbolsOnly = items
      .map((s: any) => (typeof s === "string" ? s : s?.symbol))
      .filter((s: any) => !!s);

    return res.json({
      success: true,
      watchlist,
      items,
      symbols: symbolsOnly,
    });
  })
);

// DELETE /api/watchlist/:id - Delete a watchlist
router.delete(
  "/:id",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const userId = req.user!.id;
    const { id } = req.params;
    if (!isObjectIdString(id)) return res.status(400).json({ error: "Invalid watchlist id" });

    if (!id) {
      return res.status(400).json({ error: "Watchlist ID is required" });
    }

    const watchlist = await Watchlist.findById(id);

    if (!watchlist) {
      return res.status(404).json({ error: "Watchlist not found" });
    }

    // Verify ownership of the watchlist
    if (watchlist.userId !== userId) {
      return res.status(403).json({ error: "Access denied" });
    }

    await Watchlist.findByIdAndDelete(id);

    return res.json({
      success: true,
      message: "Watchlist deleted successfully",
    });
  })
);

// GET /api/watchlist/system/:type - Get system watchlist (e.g. all binance futures)
router.get(
  "/system/:type",
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { type } = req.params;

    if (type !== "binance-futures") {
      return res
        .status(400)
        .json({ error: "Unsupported system watchlist type" });
    }

    // Get the Binance instrument model
    const Instrument = getInstrumentModel("binance");

    // Check if we have instruments in DB
    const count = await Instrument.countDocuments({
      exchange: "BINANCE",
      instrument_type: "FUTURES",
    });

    console.log(`[System Watchlist] Current instrument count: ${count}`);

    // If no instruments or very few (likely test data), sync from Binance
    if (count < 10) {
      console.log(
        "[System Watchlist] Count < 10, initiating sync from Binance...",
      );
      // If we have some but few, clear them first to avoid duplicates/stale data
      if (count > 0) {
        console.log("[System Watchlist] Clearing existing instruments...");
        await Instrument.deleteMany({
          exchange: "BINANCE",
          instrument_type: "FUTURES",
        });
      }

      console.log(
        "[System Watchlist] Fetching exchange info from Binance...",
      );
      const binanceService = new BinanceService();
      const exchangeInfo = await binanceService.getFuturesExchangeInfo();
      console.log(
        `[System Watchlist] Fetched ${exchangeInfo?.symbols?.length} symbols from Binance`,
      );

      if (exchangeInfo && exchangeInfo.symbols) {
        const instruments = exchangeInfo.symbols
          .filter((s: { status: string }) => s.status === "TRADING")
          .map((s: any) => ({
            instrument_token: s.symbol, // Use symbol as token for Binance
            tradingsymbol: s.symbol,
            name: s.pair || s.symbol,
            exchange: "BINANCE",
            instrument_type: "FUTURES",
            segment: "FUTURES",
            tick_size: s.filters.find(
              (f: any) => f.filterType === "PRICE_FILTER",
            )?.tickSize,
            lot_size: s.filters.find((f: any) => f.filterType === "LOT_SIZE")
              ?.stepSize,
            last_price: 0, // Will be updated by websocket
          }));

        console.log(
          `[System Watchlist] Inserting ${instruments.length} trading instruments...`,
        );
        if (instruments.length > 0) {
          await Instrument.insertMany(instruments);
          console.log("[System Watchlist] Insert successful");
        }
      }
    }

    // Fetch all instruments
    const instruments = await Instrument.find({
      exchange: "BINANCE",
      instrument_type: "FUTURES",
    }).sort({ tradingsymbol: 1 });

    const items = instruments.map((i) => ({
      symbol: i.tradingsymbol,
      name: i.name,
      exchange: i.exchange,
      instrument_type: i.instrument_type,
    }));

    const symbols = items.map((i) => i.symbol);

    return res.json({
      success: true,
      items,
      symbols,
      watchlistId: "system-binance-futures",
      watchlistName: "Binance Futures",
    });
  })
);

export default router;
