import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// setup.ts mocks this module globally; this file tests the real service.
type Service = typeof import("./binance-websocket").default;

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];
  readyState = FakeWebSocket.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }
  send() {}
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
  fail() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onerror?.(new Error("down"));
    this.onclose?.();
  }
  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

describe("BinanceWebSocketService reconnects (TA-050)", () => {
  let service: Service;

  beforeEach(async () => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.resetModules();
    service = (await vi.importActual<typeof import("./binance-websocket")>("./binance-websocket")).default;
  });

  afterEach(() => {
    service.disconnect();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps reconnecting past the old 5-attempt limit, with capped exponential backoff", async () => {
    service.connect("usdm").catch(() => {});
    for (let attempt = 0; attempt < 8; attempt++) {
      const socket = FakeWebSocket.instances.at(-1)!;
      socket.fail();
      const expectedDelay = Math.min(3000 * 2 ** attempt, 120_000);
      await vi.advanceTimersByTimeAsync(expectedDelay - 1);
      expect(FakeWebSocket.instances).toHaveLength(attempt + 1); // not yet
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeWebSocket.instances).toHaveLength(attempt + 2);
    }
    expect(FakeWebSocket.instances.at(-1)!.url).toContain("fstream.binance.com");
  });

  it("recycles a socket that is open but silent for 60s", async () => {
    service.connect("usdm").catch(() => {});
    const socket = FakeWebSocket.instances[0];
    socket.open();

    await vi.advanceTimersByTimeAsync(45_000);
    socket.onmessage?.({ data: "[]" }); // still alive
    await vi.advanceTimersByTimeAsync(45_000);
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);

    await vi.advanceTimersByTimeAsync(30_000); // > 60s since last message
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    await vi.advanceTimersByTimeAsync(3000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it("does not reconnect after an intentional disconnect", async () => {
    service.connect("usdm").catch(() => {});
    FakeWebSocket.instances[0].fail();
    service.disconnect();
    await vi.advanceTimersByTimeAsync(200_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});
