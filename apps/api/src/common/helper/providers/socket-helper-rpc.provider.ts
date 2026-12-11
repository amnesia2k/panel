import { randomUUID } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import type { RpcError, RpcMethodName, RpcMethods } from '@panel/protocol';
import { HelperRpcError } from '../helper-rpc.errors';
import type { HelperRpc } from '../helper-rpc.interface';

interface PendingCall {
  id: string;
  line: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
}

interface HelperReply {
  id?: string;
  result?: unknown;
  error?: RpcError;
}

const CLOSED_MESSAGE = 'Helper client closed';

/**
 * Talks to panel-helper over its Unix socket with newline-delimited JSON.
 *
 * The helper answers one request at a time per connection, so calls queue up
 * and go out in order. The connection opens lazily and reopens after any
 * failure; a failure rejects only the call in flight, and queued calls retry
 * on the fresh connection.
 */
export class SocketHelperRpcProvider implements HelperRpc {
  private socket: Socket | undefined;
  private buffer = '';
  private readonly queue: PendingCall[] = [];
  private inFlight: PendingCall | undefined;
  private isClosed = false;

  constructor(
    private readonly socketPath: string,
    private readonly timeoutMs: number,
  ) {}

  call<M extends RpcMethodName>(
    method: M,
    params: RpcMethods[M]['params'],
    ticket?: string,
  ): Promise<RpcMethods[M]['result']> {
    if (this.isClosed) {
      return Promise.reject(new HelperRpcError('unreachable', CLOSED_MESSAGE));
    }
    const id = randomUUID();
    const line = `${JSON.stringify({ id, method, params, ...(ticket ? { ticket } : {}) })}\n`;
    return new Promise((resolve, reject) => {
      this.queue.push({
        id,
        line,
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      this.sendNext();
    });
  }

  close(): void {
    this.isClosed = true;
    const closed = new HelperRpcError('unreachable', CLOSED_MESSAGE);
    this.failInFlight(closed);
    for (const call of this.queue.splice(0)) call.reject(closed);
    this.socket?.destroy();
    this.socket = undefined;
  }

  private sendNext(): void {
    if (this.inFlight || this.queue.length === 0) return;
    const call = this.queue.shift()!;
    this.inFlight = call;
    call.timer = setTimeout(() => {
      // Drop the connection: a late reply must not be matched to the next call.
      this.socket?.destroy();
      this.failInFlight(
        new HelperRpcError(
          'timeout',
          `Helper did not answer within ${this.timeoutMs} ms`,
        ),
      );
    }, this.timeoutMs);
    this.openSocket().write(call.line);
  }

  private openSocket(): Socket {
    if (this.socket && !this.socket.destroyed) return this.socket;
    const socket = connect(this.socketPath);
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => this.onData(chunk));
    socket.on('error', (error) => {
      this.failInFlight(
        new HelperRpcError(
          'unreachable',
          `Helper socket error: ${error.message}`,
        ),
      );
    });
    socket.on('close', () => {
      if (this.socket === socket) this.socket = undefined;
      this.failInFlight(
        new HelperRpcError('unreachable', 'Helper connection closed'),
      );
    });
    this.socket = socket;
    this.buffer = '';
    return socket;
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      this.onLine(line);
      newline = this.buffer.indexOf('\n');
    }
  }

  private onLine(line: string): void {
    const call = this.inFlight;
    if (!call) return;

    let reply: HelperReply;
    try {
      reply = JSON.parse(line) as HelperReply;
    } catch {
      this.socket?.destroy();
      this.failInFlight(
        new HelperRpcError('internal', 'Helper sent invalid JSON'),
      );
      return;
    }
    if (reply.id !== call.id) {
      this.socket?.destroy();
      this.failInFlight(
        new HelperRpcError('internal', 'Helper reply id mismatch'),
      );
      return;
    }

    this.finish(call);
    if (reply.error)
      call.reject(new HelperRpcError(reply.error.code, reply.error.message));
    else call.resolve(reply.result);
    this.sendNext();
  }

  private finish(call: PendingCall): void {
    clearTimeout(call.timer);
    if (this.inFlight === call) this.inFlight = undefined;
  }

  private failInFlight(error: HelperRpcError): void {
    const call = this.inFlight;
    if (call) {
      this.finish(call);
      call.reject(error);
    }
    if (!this.isClosed && this.queue.length > 0)
      setImmediate(() => this.sendNext());
  }
}
