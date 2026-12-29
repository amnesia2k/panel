import type { Socket } from 'node:net';
import type { TerminalInfo } from '@panel/protocol';
import type { WebSocket } from 'ws';
import {
  ACTIVITY_TOUCH_INTERVAL_MS,
  CONTROL_FRAME_MAX_BYTES,
  INPUT_MAX_PENDING_BYTES,
  OUTPUT_DRAIN_CHECK_MS,
  OUTPUT_HIGH_WATER_BYTES,
  OUTPUT_LOW_WATER_BYTES,
  TERMINAL_CLOSE,
} from '../terminals.constants';
import {
  attachedFrame,
  parseControlFrame,
  type ResizeFrame,
} from './terminal-frames';

/** The parts of a ws WebSocket the bridge uses; tests pass a fake. */
export type TerminalSocket = Pick<
  WebSocket,
  | 'readyState'
  | 'bufferedAmount'
  | 'send'
  | 'close'
  | 'ping'
  | 'terminate'
  | 'on'
>;

/** The parts of the helper's stream socket the bridge uses. */
export type HelperPipe = Pick<
  Socket,
  'write' | 'pause' | 'resume' | 'destroy' | 'on' | 'writableLength'
>;

/** What happened to a terminal whose helper stream closed. */
export type StreamEnd = 'ended' | 'takenOver' | 'unknown';

export interface BridgeDeps {
  /** terminal.resize on the helper. */
  resize(cols: number, rows: number): Promise<void>;
  /** Typing happened: keep the panel session alive. */
  touch(): void;
  /** Asked once the helper closes the stream: did the terminal end, or did another tab take it? */
  whyClosed(): Promise<StreamEnd>;
  now(): number;
}

/** WebSocket.OPEN, without importing the runtime class into tests. */
const OPEN = 1;

/**
 * One terminal's bytes between the browser's WebSocket and the helper's
 * stream. Output goes as binary frames; when the browser falls behind the
 * helper's stream is paused (so the helper stops reading the PTY: PLAN.md
 * 5.12.3 "Flood control") and resumed once it has caught up. Typing goes
 * the other way, unchanged: the API never reads or interprets it.
 */
export class TerminalBridge {
  private stopped = false;
  private paused = false;
  private lastTouch = Number.NEGATIVE_INFINITY;
  private resizing = false;
  private pendingResize?: ResizeFrame;
  private drainTimer?: NodeJS.Timeout;
  /** Cleared on ping, set on pong; still false at the next round means gone. */
  isAlive = true;

  constructor(
    private readonly socket: TerminalSocket,
    private readonly pipe: HelperPipe,
    private readonly deps: BridgeDeps,
  ) {}

  /** Sends the attached frame and starts passing bytes both ways. */
  start(terminal: TerminalInfo, replayBytes: number): void {
    this.socket.send(attachedFrame(terminal, replayBytes));
    this.pipe.on('data', (chunk: Buffer) => this.output(chunk));
    this.pipe.on('close', () => this.helperClosed());
    // 'close' follows; this only keeps an error from being thrown.
    this.pipe.on('error', () => undefined);
    this.socket.on('message', (data, isBinary) => this.input(data, isBinary));
    this.socket.on('pong', () => {
      this.isAlive = true;
    });
    this.socket.on('close', () => this.end());
    this.socket.on('error', () => this.end());
    this.pipe.resume();
  }

  /** Closes the browser's socket and lets the terminal go on detached. */
  stop(code: number, reason: string): void {
    if (this.stopped) return;
    this.end();
    if (this.socket.readyState === OPEN) this.socket.close(code, reason);
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  private end(): void {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.drainTimer);
    // The helper keeps the shell running, detached, for 15 minutes.
    this.pipe.destroy();
  }

  private output(chunk: Buffer): void {
    if (this.stopped || this.socket.readyState !== OPEN) return;
    this.socket.send(chunk, { binary: true });
    if (!this.paused && this.socket.bufferedAmount > OUTPUT_HIGH_WATER_BYTES) {
      this.paused = true;
      this.pipe.pause();
      this.scheduleDrainCheck();
    }
  }

  private scheduleDrainCheck(): void {
    this.drainTimer = setTimeout(() => {
      if (this.stopped) return;
      if (this.socket.bufferedAmount > OUTPUT_LOW_WATER_BYTES) {
        this.scheduleDrainCheck();
        return;
      }
      this.paused = false;
      this.pipe.resume();
    }, OUTPUT_DRAIN_CHECK_MS);
  }

  private input(data: unknown, isBinary: boolean): void {
    if (this.stopped) return;
    const bytes = toBuffer(data);
    if (!isBinary) {
      this.control(bytes);
      return;
    }
    if (this.pipe.writableLength > INPUT_MAX_PENDING_BYTES) {
      this.stop(TERMINAL_CLOSE.policy, 'Too much typing at once');
      return;
    }
    this.pipe.write(bytes);
    const now = this.deps.now();
    if (now - this.lastTouch >= ACTIVITY_TOUCH_INTERVAL_MS) {
      this.lastTouch = now;
      this.deps.touch();
    }
  }

  private control(bytes: Buffer): void {
    const frame =
      bytes.length <= CONTROL_FRAME_MAX_BYTES
        ? parseControlFrame(bytes.toString('utf8'))
        : undefined;
    if (!frame) {
      this.stop(TERMINAL_CLOSE.policy, 'Unknown message');
      return;
    }
    // Dragging a window edge sends many; only the latest size matters.
    if (this.resizing) {
      this.pendingResize = frame;
      return;
    }
    void this.resize(frame);
  }

  private async resize(frame: ResizeFrame): Promise<void> {
    this.resizing = true;
    try {
      await this.deps.resize(frame.cols, frame.rows);
    } catch {
      // The terminal just ended or the helper restarted; the stream's own
      // close says which.
    }
    this.resizing = false;
    const next = this.pendingResize;
    this.pendingResize = undefined;
    if (next && !this.stopped) void this.resize(next);
  }

  private helperClosed(): void {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.drainTimer);
    this.deps.whyClosed().then(
      (why) => this.closeSocket(why),
      () => this.closeSocket('unknown'),
    );
  }

  private closeSocket(why: StreamEnd): void {
    if (this.socket.readyState !== OPEN) return;
    if (why === 'takenOver') {
      this.socket.close(TERMINAL_CLOSE.takenOver, 'Opened in another tab');
      return;
    }
    if (why === 'ended') {
      this.socket.close(TERMINAL_CLOSE.ended, 'Terminal ended');
      return;
    }
    this.socket.close(
      TERMINAL_CLOSE.helperUnavailable,
      "The panel's helper isn't answering",
    );
  }
}

/** ws hands frames over as a Buffer (or fragments of one). */
function toBuffer(data: unknown): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data as Buffer[]);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return Buffer.alloc(0);
}
