import { EventEmitter } from 'node:events';
import type { TerminalInfo } from '@panel/protocol';
import {
  OUTPUT_DRAIN_CHECK_MS,
  OUTPUT_HIGH_WATER_BYTES,
  TERMINAL_CLOSE,
} from '../terminals.constants';
import {
  TerminalBridge,
  type BridgeDeps,
  type HelperPipe,
  type StreamEnd,
  type TerminalSocket,
} from './terminal-bridge';

class FakeSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent: unknown[] = [];
  closed?: [number, string];
  send(data: unknown) {
    this.sent.push(data);
  }
  close(code: number, reason: string) {
    this.closed = [code, reason];
    this.readyState = 3;
  }
  ping() {}
  terminate() {}
}

class FakePipe extends EventEmitter {
  written: Buffer[] = [];
  paused = false;
  destroyed = false;
  writableLength = 0;
  write(data: Buffer) {
    this.written.push(data);
    return true;
  }
  pause() {
    this.paused = true;
    return this;
  }
  resume() {
    this.paused = false;
    return this;
  }
  destroy() {
    this.destroyed = true;
    return this;
  }
}

const TERMINAL = { id: 'a'.repeat(32) } as TerminalInfo;

function setup(why: StreamEnd = 'ended') {
  const socket = new FakeSocket();
  const pipe = new FakePipe();
  let now = 0;
  const deps = {
    resize: jest
      .fn<Promise<void>, [number, number]>()
      .mockResolvedValue(undefined),
    touch: jest.fn(),
    whyClosed: jest.fn<Promise<StreamEnd>, []>().mockResolvedValue(why),
    now: () => now,
  } satisfies BridgeDeps;
  const bridge = new TerminalBridge(
    socket as unknown as TerminalSocket,
    pipe as unknown as HelperPipe,
    deps,
  );
  bridge.start(TERMINAL, 7);
  return { socket, pipe, deps, bridge, advance: (ms: number) => (now += ms) };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('TerminalBridge', () => {
  afterEach(() => jest.useRealTimers());

  it('says what it attached to first, then passes output as binary frames', () => {
    const { socket, pipe } = setup();
    expect(JSON.parse(socket.sent[0] as string)).toEqual({
      type: 'attached',
      terminal: TERMINAL,
      replayBytes: 7,
    });
    pipe.emit('data', Buffer.from('hello'));
    expect(socket.sent[1]).toEqual(Buffer.from('hello'));
  });

  it('passes typing to the helper unchanged and counts it as activity once a minute', () => {
    const { socket, pipe, deps, advance } = setup();
    socket.emit('message', Buffer.from('ls\r'), true);
    socket.emit('message', Buffer.from('x'), true);
    expect(Buffer.concat(pipe.written).toString()).toBe('ls\rx');
    expect(deps.touch).toHaveBeenCalledTimes(1);
    advance(60_000);
    socket.emit('message', Buffer.from('y'), true);
    expect(deps.touch).toHaveBeenCalledTimes(2);
  });

  it('pauses the helper while the browser is behind, and resumes once it caught up', () => {
    jest.useFakeTimers();
    const { socket, pipe } = setup();
    socket.bufferedAmount = OUTPUT_HIGH_WATER_BYTES + 1;
    pipe.emit('data', Buffer.from('y\n'));
    expect(pipe.paused).toBe(true);
    jest.advanceTimersByTime(OUTPUT_DRAIN_CHECK_MS);
    expect(pipe.paused).toBe(true);
    socket.bufferedAmount = 0;
    jest.advanceTimersByTime(OUTPUT_DRAIN_CHECK_MS);
    expect(pipe.paused).toBe(false);
  });

  it('sends a resize on, keeping only the latest while one is in flight', async () => {
    const { socket, deps } = setup();
    let finish: () => void = () => undefined;
    deps.resize.mockImplementationOnce(
      () => new Promise<void>((resolve) => (finish = resolve)),
    );
    const frame = (cols: number) =>
      Buffer.from(JSON.stringify({ type: 'resize', cols, rows: 24 }));
    socket.emit('message', frame(80), false);
    socket.emit('message', frame(90), false);
    socket.emit('message', frame(100), false);
    finish();
    await flush();
    expect(deps.resize.mock.calls).toEqual([
      [80, 24],
      [100, 24],
    ]);
  });

  it('closes a socket that sends something other than a resize as text', () => {
    const { socket, pipe } = setup();
    socket.emit('message', Buffer.from('{"type":"exec"}'), false);
    expect(socket.closed?.[0]).toBe(TERMINAL_CLOSE.policy);
    expect(pipe.destroyed).toBe(true);
  });

  it('closes a client that floods typing faster than the helper takes it', () => {
    const { socket, pipe } = setup();
    pipe.writableLength = 2 * 1024 * 1024;
    socket.emit('message', Buffer.from('x'), true);
    expect(socket.closed?.[0]).toBe(TERMINAL_CLOSE.policy);
  });

  it('a closed tab detaches: the helper stream is dropped, nothing else', () => {
    const { socket, pipe, deps } = setup();
    socket.emit('close');
    expect(pipe.destroyed).toBe(true);
    expect(deps.whyClosed).not.toHaveBeenCalled();
  });

  it.each([
    ['ended', TERMINAL_CLOSE.ended],
    ['takenOver', TERMINAL_CLOSE.takenOver],
    ['unknown', TERMINAL_CLOSE.helperUnavailable],
  ] as const)(
    'when the helper closes the stream and the terminal %s, the page is told',
    async (why, code) => {
      const { socket, pipe } = setup(why);
      pipe.emit('close');
      await flush();
      expect(socket.closed?.[0]).toBe(code);
    },
  );
});
