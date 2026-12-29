import { attachedFrameSchema, type TerminalInfo } from "./terminal-contracts";
import { closeOutcome, reconnectDelay, shouldKeepTrying, type CloseOutcome } from "./terminal-reconnect";

/**
 * The largest input frame sent; a big paste goes in several. The API's
 * WebSocket plugin caps every socket's frames at 8 KiB (the live socket's
 * limit), so this stays well under it.
 */
export const MAX_INPUT_FRAME_BYTES = 4 * 1024;

/** WebSocket.OPEN, without depending on the browser's class in tests. */
const OPEN = 1;

/** The parts of a browser WebSocket this uses; tests pass a fake. */
export interface StreamSocket {
  readyState: number;
  binaryType: BinaryType;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
}

export type ConnectionState = "connecting" | "live" | "reconnecting" | "stopped";

export interface ConnectionHandlers {
  /** Attached (again): clear the screen, the replay follows. */
  onAttached: (terminal: TerminalInfo, replayBytes: number) => void;
  onOutput: (bytes: Uint8Array) => void;
  onState: (state: ConnectionState) => void;
  /** Stopped for good; why, as the close policy put it. */
  onStopped: (outcome: Exclude<CloseOutcome, "retry"> | "gave-up") => void;
}

export interface ConnectionDeps {
  /** Opens the stream with a one-time ticket. */
  openSocket: (ticket: string) => StreamSocket;
  /** A fresh ticket for reattaching (POST …/attach with the resume key). */
  reattach: () => Promise<string>;
  /** Whether a failed reattach means the terminal is gone (404) rather than a blip. */
  isGone: (error: unknown) => boolean;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * One terminal's stream: output in, typing and size out, and reattaching
 * by itself after a dropped connection (the helper keeps the shell 15
 * minutes with its last output). Knows nothing of xterm or React.
 */
export class TerminalConnection {
  private socket?: StreamSocket;
  private state: ConnectionState = "connecting";
  private attempt = 0;
  private droppedAt?: number;
  private timer?: unknown;
  private size?: { cols: number; rows: number };
  private isStopped = false;
  private readonly encoder = new TextEncoder();
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  constructor(
    private readonly deps: ConnectionDeps,
    private readonly handlers: ConnectionHandlers,
  ) {
    this.now = deps.now ?? (() => Date.now());
    this.setTimer = deps.setTimer ?? ((fn, ms) => window.setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((handle) => window.clearTimeout(handle as number));
  }

  /** Connects with the ticket POST /terminals (or …/attach) returned. */
  start(ticket: string): void {
    this.isStopped = false;
    this.connect(ticket);
  }

  /** Reattaches now (after "taken over", when asked to take it back). */
  resume(): void {
    this.isStopped = false;
    this.attempt = 0;
    this.droppedAt = undefined;
    this.setState("connecting");
    void this.reattach();
  }

  /** Typing, as xterm's onData gives it. */
  sendText(data: string): void {
    this.sendBytes(this.encoder.encode(data));
  }

  /** xterm's onBinary: one byte per character (mouse reports in X10 mode). */
  sendBinaryString(data: string): void {
    const bytes = new Uint8Array(data.length);
    for (let i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i) & 0xff;
    this.sendBytes(bytes);
  }

  /** Every size change; the latest one is sent again after each reattach. */
  resize(cols: number, rows: number): void {
    this.size = { cols, rows };
    this.sendResize();
  }

  /** Leaves the shell running (detached); the page is going away. */
  dispose(): void {
    this.isStopped = true;
    this.clearTimer(this.timer);
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      socket.onclose = null;
      socket.close(1000, "Tab closed");
    }
  }

  private sendBytes(bytes: Uint8Array): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== OPEN || this.state !== "live") return;
    for (let offset = 0; offset < bytes.length; offset += MAX_INPUT_FRAME_BYTES) {
      socket.send(bytes.subarray(offset, offset + MAX_INPUT_FRAME_BYTES));
    }
  }

  private sendResize(): void {
    const socket = this.socket;
    if (!this.size || !socket || socket.readyState !== OPEN || this.state !== "live") return;
    socket.send(JSON.stringify({ type: "resize", cols: this.size.cols, rows: this.size.rows }));
  }

  private connect(ticket: string): void {
    const socket = this.deps.openSocket(ticket);
    socket.binaryType = "arraybuffer";
    this.socket = socket;
    socket.onmessage = (event: MessageEvent) => this.onMessage(event.data);
    socket.onclose = (event: CloseEvent) => this.onClose(socket, event.code);
    socket.onerror = () => undefined;
  }

  private onMessage(data: unknown): void {
    if (typeof data === "string") {
      let parsed: unknown;
      try {
        parsed = JSON.parse(data);
      } catch {
        return;
      }
      const frame = attachedFrameSchema.safeParse(parsed);
      if (!frame.success) return;
      this.attempt = 0;
      this.droppedAt = undefined;
      this.setState("live");
      this.handlers.onAttached(frame.data.terminal, frame.data.replayBytes);
      this.sendResize();
      return;
    }
    if (data instanceof ArrayBuffer) this.handlers.onOutput(new Uint8Array(data));
  }

  private onClose(socket: StreamSocket, code: number): void {
    if (socket !== this.socket || this.isStopped) return;
    this.socket = undefined;
    const outcome = closeOutcome(code);
    if (outcome !== "retry") {
      this.stop(outcome);
      return;
    }
    this.droppedAt ??= this.now();
    this.scheduleReattach();
  }

  private scheduleReattach(): void {
    if (this.droppedAt !== undefined && !shouldKeepTrying(this.droppedAt, this.now())) {
      this.stop("gave-up");
      return;
    }
    this.setState("reconnecting");
    const delay = reconnectDelay(this.attempt);
    this.attempt++;
    this.timer = this.setTimer(() => void this.reattach(), delay);
  }

  private async reattach(): Promise<void> {
    if (this.isStopped) return;
    let ticket: string;
    try {
      ticket = await this.deps.reattach();
    } catch (error: unknown) {
      if (this.isStopped) return;
      if (this.deps.isGone(error)) {
        this.stop("gone");
        return;
      }
      this.droppedAt ??= this.now();
      this.scheduleReattach();
      return;
    }
    if (this.isStopped) return;
    this.connect(ticket);
  }

  private stop(outcome: Exclude<CloseOutcome, "retry"> | "gave-up"): void {
    this.isStopped = true;
    this.clearTimer(this.timer);
    this.setState("stopped");
    this.handlers.onStopped(outcome);
  }

  private setState(state: ConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    this.handlers.onState(state);
  }
}
