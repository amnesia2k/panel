import { describe, expect, it, vi } from "vitest";
import { MAX_INPUT_FRAME_BYTES, TerminalConnection, type ConnectionHandlers, type StreamSocket } from "./terminal-connection";
import { closeOutcome, reconnectDelay, RECONNECT_GIVE_UP_MS, shouldKeepTrying } from "./terminal-reconnect";

const TERMINAL = {
  id: "a".repeat(32),
  account: "ada",
  root: false,
  dir: "/",
  shell: "/bin/zsh",
  cols: 80,
  rows: 24,
  startedAt: "2026-12-28T10:00:00Z",
  attached: true,
  lastInputAt: "2026-12-28T10:00:00Z",
  recording: false,
};

class FakeSocket implements StreamSocket {
  readyState = 1;
  binaryType: BinaryType = "blob";
  sent: (string | Uint8Array)[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(readonly ticket: string) {}

  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    this.sent.push(typeof data === "string" ? data : new Uint8Array(data as ArrayBuffer));
  }
  close(): void {
    this.readyState = 3;
  }
  attach(): void {
    this.onmessage?.({ data: JSON.stringify({ type: "attached", terminal: TERMINAL, replayBytes: 5 }) } as MessageEvent);
  }
  output(text: string): void {
    this.onmessage?.({ data: new TextEncoder().encode(text).buffer } as MessageEvent);
  }
  drop(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code } as CloseEvent);
  }
}

function setup(reattach: () => Promise<string> = () => Promise.resolve("t2")) {
  let clock = 0;
  const timers: { fn: () => void; at: number }[] = [];
  const sockets: FakeSocket[] = [];
  const handlers: ConnectionHandlers = { onAttached: vi.fn(), onOutput: vi.fn(), onState: vi.fn(), onStopped: vi.fn() };
  const connection = new TerminalConnection(
    {
      openSocket: (ticket) => {
        const socket = new FakeSocket(ticket);
        sockets.push(socket);
        return socket;
      },
      reattach,
      isGone: (error) => error instanceof Error && error.message === "gone",
      now: () => clock,
      setTimer: (fn, ms) => timers.push({ fn, at: clock + ms }),
      clearTimer: () => undefined,
    },
    handlers,
  );
  const advance = async (ms: number) => {
    clock += ms;
    for (const timer of timers.splice(0).filter((t) => t.at <= clock)) timer.fn();
    await Promise.resolve();
    await Promise.resolve();
  };
  return { connection, sockets, handlers, advance };
}

describe("terminal stream close codes", () => {
  it("only a dropped connection or a busy server reattaches", () => {
    expect(closeOutcome(1006)).toBe("retry");
    expect(closeOutcome(1011)).toBe("retry");
    expect(closeOutcome(1013)).toBe("retry");
    expect(closeOutcome(1000)).toBe("ended");
    expect(closeOutcome(4001)).toBe("session-ended");
    expect(closeOutcome(4003)).toBe("refused");
    expect(closeOutcome(4004)).toBe("gone");
    expect(closeOutcome(4008)).toBe("taken-over");
  });

  it("backs off from half a second to 15 s, and stops before the helper's 15 minutes", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map(reconnectDelay)).toEqual([500, 1000, 2000, 4000, 8000, 15_000, 15_000]);
    expect(shouldKeepTrying(0, RECONNECT_GIVE_UP_MS - 1)).toBe(true);
    expect(shouldKeepTrying(0, RECONNECT_GIVE_UP_MS)).toBe(false);
  });
});

describe("terminal connection", () => {
  it("sends typing and size only once attached, and big pastes in 64 KiB frames", () => {
    const { connection, sockets, handlers } = setup();
    connection.start("t1");
    connection.sendText("early");
    connection.resize(120, 40);
    expect(sockets[0]?.sent).toEqual([]);
    sockets[0]?.attach();
    expect(handlers.onAttached).toHaveBeenCalledWith(TERMINAL, 5);
    expect(sockets[0]?.sent).toEqual([JSON.stringify({ type: "resize", cols: 120, rows: 40 })]);
    connection.sendText("x".repeat(MAX_INPUT_FRAME_BYTES + 10));
    const frames = sockets[0]?.sent.slice(1) as Uint8Array[];
    expect(frames.map((f) => f.length)).toEqual([MAX_INPUT_FRAME_BYTES, 10]);
  });

  it("hands output bytes over as they come", () => {
    const { connection, sockets, handlers } = setup();
    connection.start("t1");
    sockets[0]?.attach();
    sockets[0]?.output("hi");
    expect(handlers.onOutput).toHaveBeenCalledWith(new Uint8Array([104, 105]));
  });

  it("reattaches with a fresh ticket after a drop, and resends the size", async () => {
    const reattach = vi.fn(() => Promise.resolve("t2"));
    const { connection, sockets, handlers, advance } = setup(reattach);
    connection.start("t1");
    sockets[0]?.attach();
    connection.resize(100, 30);
    sockets[0]?.drop(1006);
    expect(handlers.onState).toHaveBeenLastCalledWith("reconnecting");
    await advance(500);
    expect(reattach).toHaveBeenCalledTimes(1);
    expect(sockets[1]?.ticket).toBe("t2");
    sockets[1]?.attach();
    expect(handlers.onAttached).toHaveBeenCalledTimes(2);
    expect(sockets[1]?.sent).toEqual([JSON.stringify({ type: "resize", cols: 100, rows: 30 })]);
  });

  it("keeps trying through a helper restart, then gives up when the shell would be gone", async () => {
    const reattach = vi.fn(() => Promise.reject(new Error("unreachable")));
    const { connection, sockets, handlers, advance } = setup(reattach);
    connection.start("t1");
    sockets[0]?.attach();
    sockets[0]?.drop(1006);
    for (let i = 0; i < 80; i++) await advance(15_000);
    expect(reattach.mock.calls.length).toBeGreaterThan(5);
    expect(handlers.onStopped).toHaveBeenCalledWith("gave-up");
  });

  it("stops when the terminal is gone, ended or taken over by another tab", async () => {
    const gone = setup(() => Promise.reject(new Error("gone")));
    gone.connection.start("t1");
    gone.sockets[0]?.drop(1006);
    await gone.advance(500);
    expect(gone.handlers.onStopped).toHaveBeenCalledWith("gone");

    for (const [code, outcome] of [
      [1000, "ended"],
      [4008, "taken-over"],
      [4001, "session-ended"],
    ] as const) {
      const run = setup();
      run.connection.start("t1");
      run.sockets[0]?.attach();
      run.sockets[0]?.drop(code);
      expect(run.handlers.onStopped).toHaveBeenCalledWith(outcome);
      expect(run.sockets).toHaveLength(1);
    }
  });

  it("taking a terminal back reattaches straight away", async () => {
    const { connection, sockets, advance } = setup();
    connection.start("t1");
    sockets[0]?.attach();
    sockets[0]?.drop(4008);
    connection.resume();
    await advance(0);
    expect(sockets).toHaveLength(2);
  });
});
