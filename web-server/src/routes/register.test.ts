import { describe, expect, it, vi } from "vitest";

// Express 5 (path-to-regexp v8) throws while *registering* a route whose path uses the old
// syntax (unnamed `*`, `:param?`, regex characters). Importing every router mounted in
// server.ts registers all of them.
const routerModules = [
  "./accounts", "./auth", "./binance", "./funds", "./historical-data", "./holdings",
  "./notifications", "./orders", "./positions", "./prices", "./search", "./settings",
  "./trading", "./upstox", "./watchlist", "./invite", "./gym", "./journal", "./admin",
  "../markets/routes", "../crypto",
];

describe("router registration under Express 5", () => {
  it.each(routerModules)("registers %s", async (path) => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const mod = await import(path);
    const router = mod.default ?? mod.marketsRouter ?? mod.cryptoRouter ?? mod.router;
    expect(router).toBeDefined();
    expect(Array.isArray(router.stack)).toBe(true);
  });
});
