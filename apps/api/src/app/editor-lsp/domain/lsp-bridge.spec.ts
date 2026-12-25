import type { LspReceiveResult } from '@panel/protocol';
import { HelperRpcError } from '../../../common/helper/helper-rpc.errors';
import type { HelperRpc } from '../../../common/helper/helper-rpc.interface';
import { BRIDGE_CLOSE, type BridgeSocket, LspBridge } from './lsp-bridge';

class FakeSocket implements BridgeSocket {
  readyState = 1;
  bufferedAmount = 0;
  sent: unknown[] = [];
  closedWith?: number;
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(code?: number): void {
    this.closedWith = code;
    this.readyState = 3;
  }
}

/** A helper that answers lsp.receive from a script, one step per call. */
function helper(steps: Array<LspReceiveResult | Error>) {
  const calls: Array<{ after: number; waitMs: number; ticket?: string }> = [];
  const fake = {
    call: jest.fn((method: string, params: { after: number; waitMs: number }, ticket?: string) => {
      expect(method).toBe('lsp.receive');
      calls.push({ after: params.after, waitMs: params.waitMs, ticket });
      const step = steps.shift();
      if (!step) return new Promise(() => undefined);
      return step instanceof Error ? Promise.reject(step) : Promise.resolve(step);
    }),
    close: jest.fn(),
  };
  return { fake: fake as unknown as HelperRpc, calls };
}

const options = {
  pollMs: 15_000,
  maxBufferedBytes: 1000,
  backpressureWaitMs: 1,
  retryMs: 1,
  sleep: () => Promise.resolve(),
};

describe('LspBridge', () => {
  it('forwards batches in order and acknowledges what it forwarded', async () => {
    const socket = new FakeSocket();
    const { fake, calls } = helper([
      { messages: ['{"a":1}', '{"b":2}'], next: 2, running: true },
      { messages: [], next: 2, running: true },
      { messages: ['{"c":3}'], next: 3, running: false, reason: 'idle' },
    ]);
    await new LspBridge(socket, fake, 'ticket-1', 'abc', options).run();

    expect(calls.map((c) => c.after)).toEqual([0, 2, 2]);
    expect(calls.every((c) => c.ticket === 'ticket-1' && c.waitMs === 15_000)).toBe(true);
    expect(socket.sent).toEqual([
      { t: 'lsp', messages: ['{"a":1}', '{"b":2}'] },
      { t: 'lsp', messages: ['{"c":3}'] },
      { t: 'state', running: false, reason: 'idle' },
    ]);
    expect(socket.closedWith).toBe(BRIDGE_CLOSE.done);
  });

  it('closes with "session ended" when the helper no longer knows the session', async () => {
    const socket = new FakeSocket();
    const { fake } = helper([new HelperRpcError('unauthenticated', 'not logged in')]);
    await new LspBridge(socket, fake, 't', 'abc', options).run();
    expect(socket.closedWith).toBe(BRIDGE_CLOSE.sessionEnded);
  });

  it('retries after a timeout or a restarting helper', async () => {
    const socket = new FakeSocket();
    const { fake, calls } = helper([
      new HelperRpcError('timeout', 'call timed out'),
      new HelperRpcError('unreachable', 'helper down'),
      { messages: [], next: 0, running: false, reason: 'gone' },
    ]);
    await new LspBridge(socket, fake, 't', 'abc', options).run();
    expect(calls).toHaveLength(3);
    expect(socket.sent).toEqual([{ t: 'state', running: false, reason: 'gone' }]);
  });

  it('reports a stopped server as off', async () => {
    const socket = new FakeSocket();
    const { fake } = helper([new HelperRpcError('not_found', 'not running')]);
    await new LspBridge(socket, fake, 't', 'abc', options).run();
    expect(socket.sent).toEqual([{ t: 'state', running: false, reason: 'The language server stopped.' }]);
  });

  it('waits for a browser that is behind instead of reading more', async () => {
    const socket = new FakeSocket();
    socket.bufferedAmount = 5000;
    let waits = 0;
    const { fake, calls } = helper([{ messages: [], next: 0, running: false }]);
    const bridge = new LspBridge(socket, fake, 't', 'abc', {
      ...options,
      sleep: () => {
        waits++;
        if (waits === 3) socket.bufferedAmount = 0;
        return Promise.resolve();
      },
    });
    await bridge.run();
    expect(waits).toBe(3);
    expect(calls).toHaveLength(1);
  });

  it('stops polling once the socket is gone', async () => {
    const socket = new FakeSocket();
    socket.readyState = 3;
    const { fake, calls } = helper([]);
    await new LspBridge(socket, fake, 't', 'abc', options).run();
    expect(calls).toHaveLength(0);
  });
});
