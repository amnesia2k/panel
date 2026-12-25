import { HelperRpcError } from '../../../common/helper/helper-rpc.errors';
import type { HelperRpc } from '../../../common/helper/helper-rpc.interface';

/** The parts of a ws WebSocket the bridge uses; tests pass a fake. */
export interface BridgeSocket {
  readonly readyState: number;
  readonly bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

/** What the browser receives on the stream. */
export type StreamFrame =
  | { t: 'lsp'; messages: string[] }
  | { t: 'state'; running: boolean; reason?: string };

export interface BridgeOptions {
  /** Each long poll's wait. */
  pollMs: number;
  maxBufferedBytes: number;
  backpressureWaitMs: number;
  retryMs: number;
  sleep: (ms: number) => Promise<void>;
}

/** WebSocket.OPEN, without importing the runtime class into tests. */
const OPEN = 1;

/** Close codes the editor acts on (the live socket uses the same). */
export const BRIDGE_CLOSE = {
  done: 1000,
  sessionEnded: 4001,
} as const;

/**
 * Carries one language server's messages from the helper to the browser:
 * long-polls lsp.receive on its own helper connection and forwards each
 * batch as one frame. Ends when the server stops, the socket closes, or the
 * session does.
 */
export class LspBridge {
  private closed = false;

  constructor(
    private readonly socket: BridgeSocket,
    private readonly helper: HelperRpc,
    private readonly ticket: string,
    private readonly id: string,
    private readonly options: BridgeOptions,
  ) {}

  /** Stops polling; the poll in flight finishes and is dropped. */
  stop(): void {
    this.closed = true;
  }

  async run(): Promise<void> {
    let after = 0;
    while (!this.closed && this.socket.readyState === OPEN) {
      // Backpressure: a browser that isn't reading doesn't get more piled
      // up in the API's memory; the helper keeps the rest (and stops the
      // server if it backs up too far).
      if (this.socket.bufferedAmount > this.options.maxBufferedBytes) {
        await this.options.sleep(this.options.backpressureWaitMs);
        continue;
      }
      let answer;
      try {
        answer = await this.helper.call(
          'lsp.receive',
          { id: this.id, after, waitMs: this.options.pollMs },
          this.ticket,
        );
      } catch (error: unknown) {
        if (this.closed) return;
        if (await this.failed(error)) continue;
        return;
      }
      if (this.closed || this.socket.readyState !== OPEN) return;
      if (answer.messages.length > 0) {
        this.emit({ t: 'lsp', messages: answer.messages });
      }
      after = answer.next;
      if (!answer.running) {
        this.end(answer.reason ?? 'The language server stopped.');
        return;
      }
    }
  }

  /** Decides what a failed poll means: true to try again. */
  private async failed(error: unknown): Promise<boolean> {
    if (error instanceof HelperRpcError) {
      if (error.code === 'unauthenticated') {
        this.socket.close(BRIDGE_CLOSE.sessionEnded, 'Session ended');
        return false;
      }
      if (error.code === 'not_found') {
        this.end('The language server stopped.');
        return false;
      }
      if (error.code === 'timeout' || error.code === 'unreachable') {
        // The helper restarting, or a slow machine: try again shortly.
        await this.options.sleep(this.options.retryMs);
        return true;
      }
      this.end(error.message);
      return false;
    }
    this.end("Couldn't reach the language server.");
    return false;
  }

  private end(reason: string): void {
    this.emit({ t: 'state', running: false, reason });
    this.socket.close(BRIDGE_CLOSE.done, 'Stopped');
  }

  private emit(frame: StreamFrame): void {
    if (this.socket.readyState === OPEN) this.socket.send(JSON.stringify(frame));
  }
}
