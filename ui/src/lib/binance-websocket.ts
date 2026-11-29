"use client";

/**
 * Binance WebSocket Service
 * Handles real-time market data for Spot and USD(S)-M Futures
 * Based on Binance WebSocket API documentation
 */

type TradingSegment = "spot" | "usdm";

interface BinanceTickerData {
  symbol: string;
  lastPrice: string;
  priceChange: string;
  priceChangePercent: string;
  high: string;
  low: string;
  volume: string;
  quoteVolume?: string;
  openTime?: number;
  closeTime?: number;
}

interface SubscriptionCallback {
  (data: BinanceTickerData): void;
}

class BinanceWebSocketService {
  private ws: WebSocket | null = null;
  private reconnectAttempts = 0;
  // Reconnect forever with exponential backoff (capped). Giving up after 5 tries (~15s) froze
  // prices permanently after any longer outage or laptop sleep (TA-050).
  private readonly reconnectBaseDelay = 3000;
  private readonly reconnectMaxDelay = 120_000;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  // A socket can stay open yet deliver nothing (e.g. a retired stream); `!ticker@arr` pushes
  // about every second, so 60s of silence means the feed is dead and is recycled.
  private readonly silenceTimeoutMs = 60_000;
  private watchdogInterval: ReturnType<typeof setInterval> | null = null;
  private lastMessageAt = 0;
  private testnet = false;
  private subscribedSymbols: Set<string> = new Set();
  private callbacks: Map<string, SubscriptionCallback[]> = new Map();
  private segment: TradingSegment = "spot";
  private isConnecting = false;
  private pingInterval: ReturnType<typeof setInterval> | null = null;
  private intentionalDisconnect = false;

  // WebSocket URLs according to Binance documentation
  private readonly SPOT_WS_URL = "wss://stream.binance.com:9443/ws";
  private readonly FUTURES_WS_URL = "wss://fstream.binance.com/market/ws";
  private readonly SPOT_TESTNET_WS_URL = "wss://testnet.binance.vision/ws";
  private readonly FUTURES_TESTNET_WS_URL = "wss://stream.binancefuture.com/market/ws";

  /**
   * Initialize WebSocket connection
   */
  connect(
    segment: TradingSegment = "spot",
    testnet: boolean = false,
  ): Promise<void> {
    // SSR safety check
    if (typeof window === "undefined") {
      return Promise.resolve();
    }

    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve();
    }

    if (this.isConnecting) {
      return Promise.resolve();
    }

    this.segment = segment;
    this.testnet = testnet;
    this.isConnecting = true;
    this.intentionalDisconnect = false;

    return new Promise((resolve, reject) => {
      try {
        // Select WebSocket URL based on segment and testnet flag
        let wsUrl: string;
        if (segment === "usdm") {
          wsUrl = testnet ? this.FUTURES_TESTNET_WS_URL : this.FUTURES_WS_URL;
        } else {
          wsUrl = testnet ? this.SPOT_TESTNET_WS_URL : this.SPOT_WS_URL;
        }

        this.ws = new WebSocket(wsUrl);

        this.ws.onopen = () => {
          this.isConnecting = false;
          this.reconnectAttempts = 0;
          this.lastMessageAt = Date.now();

          // Start ping interval to keep connection alive
          this.startPingInterval();
          this.startWatchdog();

          // Subscribe to All Market Tickers Stream (!ticker@arr)
          this.subscribeToAllMarketTickers();

          resolve();
        };

        this.ws.onmessage = (event) => {
          this.lastMessageAt = Date.now();
          this.handleMessage(event.data);
        };

        this.ws.onerror = (error) => {
          console.error("Binance WebSocket error:", error);
          this.isConnecting = false;
          reject(error);
        };

        this.ws.onclose = () => {
          this.isConnecting = false;
          this.stopPingInterval();
          this.stopWatchdog();
          this.handleReconnect();
        };
      } catch (error) {
        console.error("Error connecting to Binance WebSocket:", error);
        this.isConnecting = false;
        reject(error);
      }
    });
  }

  /**
   * Subscribe to the All Market Tickers Stream
   * This provides updates for ALL symbols in a single stream
   */
  private subscribeToAllMarketTickers() {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }

    const subscribeMessage = {
      method: "SUBSCRIBE",
      params: ["!ticker@arr"],
      id: Date.now(),
    };

    this.ws.send(JSON.stringify(subscribeMessage));
  }

  /**
   * Handle incoming WebSocket messages
   */
  private handleMessage(data: string) {
    try {
      const message = JSON.parse(data);

      // Handle All Market Tickers Stream (Array of tickers)
      if (Array.isArray(message)) {
        message.forEach((tickerData: Record<string, unknown>) => {
          const symbol = tickerData.s as string;
          if (!symbol) return;

          // Only process symbols that have active subscribers
          const symbolLower = symbol.toLowerCase();
          const symbolCallbacks = this.callbacks.get(symbolLower);

          if (symbolCallbacks && symbolCallbacks.length > 0) {
            const formattedData = this.formatTickerData(tickerData);
            symbolCallbacks.forEach((callback) => {
              try {
                callback(formattedData);
              } catch (error) {
                console.error("Error in callback:", error);
              }
            });
          }
        });
        return;
      }

      // Handle different message types
      if (message.e) {
        // Event-based message (ticker, trade, etc.)
        const symbol = message.s;

        // Invoke callbacks for this symbol
        const symbolCallbacks = this.callbacks.get(symbol.toLowerCase());
        if (symbolCallbacks) {
          symbolCallbacks.forEach((callback) => {
            try {
              callback(this.formatTickerData(message));
            } catch (error) {
              console.error("Error in callback:", error);
            }
          });
        }
      } else if (message.result === null) {
        // Subscription confirmation
      } else if (message.error) {
        // Error message
        console.error("Binance WebSocket error:", message.error);
      }
    } catch (error) {
      console.error("Error parsing WebSocket message:", error);
    }
  }

  /**
   * Format ticker data to a consistent structure
   */
  private formatTickerData(rawData: Record<string, unknown>): BinanceTickerData {
    return {
      symbol: rawData.s as string,
      lastPrice: (rawData.c as string) || (rawData.p as string),
      priceChange: (rawData.p as string) || "0",
      priceChangePercent: (rawData.P as string) || "0",
      high: (rawData.h as string) || "0",
      low: (rawData.l as string) || "0",
      volume: (rawData.v as string) || "0",
      quoteVolume: rawData.q as string | undefined,
      openTime: rawData.O as number | undefined,
      closeTime: rawData.C as number | undefined,
    };
  }

  /**
   * Subscribe to ticker updates for a symbol
   */
  subscribe(symbol: string, callback: SubscriptionCallback) {
    // Safety check
    if (!symbol) {
      return;
    }

    const symbolLower = symbol.toLowerCase();

    // Add callback to the list
    if (!this.callbacks.has(symbolLower)) {
      this.callbacks.set(symbolLower, []);
    }
    this.callbacks.get(symbolLower)!.push(callback);

    // Add to subscribed symbols
    this.subscribedSymbols.add(symbolLower);
  }

  /**
   * Unsubscribe from a symbol
   */
  unsubscribe(symbol: string) {
    const symbolLower = symbol.toLowerCase();

    this.callbacks.delete(symbolLower);
    this.subscribedSymbols.delete(symbolLower);
  }

  /**
   * Handle reconnection logic
   */
  private handleReconnect() {
    // Don't reconnect if disconnect was intentional
    if (this.intentionalDisconnect || this.reconnectTimer) {
      return;
    }

    const delay = Math.min(
      this.reconnectBaseDelay * 2 ** this.reconnectAttempts,
      this.reconnectMaxDelay,
    );
    this.reconnectAttempts++;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.intentionalDisconnect) return;
      this.ws = null;
      // A failed attempt fires onclose again, which schedules the next one
      this.connect(this.segment, this.testnet).catch(() => {});
    }, delay);
  }

  /** Recycle a socket that is open but silent, so the reconnect logic can take over. */
  private startWatchdog() {
    this.stopWatchdog();
    this.watchdogInterval = setInterval(() => {
      if (
        this.ws &&
        this.ws.readyState === WebSocket.OPEN &&
        Date.now() - this.lastMessageAt > this.silenceTimeoutMs
      ) {
        console.warn("Binance WebSocket silent for 60s; reconnecting");
        this.ws.close();
      }
    }, 15_000);
  }

  private stopWatchdog() {
    if (this.watchdogInterval) {
      clearInterval(this.watchdogInterval);
      this.watchdogInterval = null;
    }
  }

  /** Time of the last message received (ms), or 0 if none yet. Useful for staleness UI. */
  getLastMessageAt(): number {
    return this.lastMessageAt;
  }

  /**
   * Start ping interval to keep connection alive
   */
  private startPingInterval() {
    if (typeof window === "undefined") return;

    this.pingInterval = setInterval(() => {
      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        // Binance WebSocket expects pong responses to ping, but we can also send list subscriptions
        const pingMessage = {
          method: "LIST_SUBSCRIPTIONS",
          id: Date.now(),
        };
        this.ws.send(JSON.stringify(pingMessage));
      }
    }, 180000); // 3 minutes (Binance timeout is 5 minutes)
  }

  /**
   * Stop ping interval
   */
  private stopPingInterval() {
    if (this.pingInterval) {
      clearInterval(this.pingInterval);
      this.pingInterval = null;
    }
  }

  /**
   * Add a symbol to watchlist (alias for subscribe without callback)
   */
  addSymbol(symbol: string) {
    // Subscribe without a specific callback - data will be handled by existing listeners
    this.subscribe(symbol, () => {
      // Default no-op callback
    });
  }

  /**
   * Remove a symbol from watchlist (alias for unsubscribe)
   */
  removeSymbol(symbol: string) {
    this.unsubscribe(symbol);
  }

  /**
   * Disconnect from WebSocket
   */
  disconnect() {
    this.intentionalDisconnect = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopWatchdog();

    if (this.ws) {
      this.stopPingInterval();
      // Clear all event handlers before closing
      this.ws.onclose = null;
      this.ws.onerror = null;
      this.ws.onmessage = null;
      this.ws.onopen = null;

      if (
        this.ws.readyState === WebSocket.CONNECTING ||
        this.ws.readyState === WebSocket.OPEN
      ) {
        this.ws.close();
      }
      this.ws = null;
    }
    this.subscribedSymbols.clear();
    this.callbacks.clear();
    this.reconnectAttempts = 0;
    this.isConnecting = false;
  }

  /**
   * Check if WebSocket is connected
   */
  isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  /**
   * Get current trading segment
   */
  getSegment(): TradingSegment {
    return this.segment;
  }
}

// Singleton instance resilient to Fast Refresh/HMR
declare global {
  // eslint-disable-next-line no-var
  var __BINANCE_WS__: BinanceWebSocketService | undefined;
}

// SSR-safe singleton creation
const createInstance = (): BinanceWebSocketService => {
  if (typeof window === "undefined") {
    return new BinanceWebSocketService();
  }

  const globalAny = globalThis as typeof globalThis & { __BINANCE_WS__?: BinanceWebSocketService };
  const existing = globalAny.__BINANCE_WS__;
  const instance = existing ?? new BinanceWebSocketService();
  globalAny.__BINANCE_WS__ = instance;
  return instance;
};

const binanceWebSocketService = createInstance();
export default binanceWebSocketService;
