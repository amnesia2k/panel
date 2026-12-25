import { EventEmitter } from 'node:events';
import type { SessionsService } from '../../auth/services/sessions.service';
import type { MetricSnapshot } from '../../monitoring/domain/metric-snapshot';
import type {
  MetricsSamplerService,
  SnapshotListener,
} from '../../monitoring/services/metrics-sampler.service';
import { parseClientMessage } from '../domain/live-messages';
import {
  LIVE_CLOSE,
  LIVE_MAX_BUFFERED_BYTES,
  LIVE_MAX_SOCKETS_PER_SESSION,
  LIVE_MESSAGE_LIMIT,
} from '../realtime.constants';
import {
  LiveConnectionsService,
  type LiveSocket,
} from './live-connections.service';
import type { LiveStreamsService } from './live-streams.service';

/** Enough of a ws socket to drive the service. */
class FakeSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent: Record<string, unknown>[] = [];
  closed?: { code: number; reason: string };
  pings = 0;
  terminated = false;

  send(text: string): void {
    this.sent.push(JSON.parse(text) as Record<string, unknown>);
  }

  close(code: number, reason: string): void {
    this.closed = { code, reason };
    this.readyState = 3;
  }

  ping(): void {
    this.pings++;
  }

  terminate(): void {
    this.terminated = true;
  }

  /** What the browser does: send a text frame. */
  receive(message: unknown): void {
    const text =
      typeof message === 'string' ? message : JSON.stringify(message);
    this.emit('message', Buffer.from(text), false);
  }

  asLive(): LiveSocket {
    return this as unknown as LiveSocket;
  }
}

class FakeSampler {
  listeners = new Set<SnapshotListener>();
  latest?: MetricSnapshot;

  current(): MetricSnapshot | undefined {
    return this.latest;
  }

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(snapshot: MetricSnapshot): void {
    for (const listener of this.listeners) listener(snapshot);
  }
}

const SNAPSHOT = { at: 1 } as MetricSnapshot;
const SUBSCRIBE = { type: 'subscribe', topic: 'metrics.live' };

function setup() {
  const active = new Set(['session-a', 'session-b']);
  const sessions = {
    isActive: (idHash: string) => active.has(idHash),
  } as unknown as SessionsService;
  const sampler = new FakeSampler();
  const streams = {
    open: jest.fn(() => Promise.resolve()),
    close: jest.fn(),
    closeAll: jest.fn(),
  };
  const service = new LiveConnectionsService(
    sessions,
    sampler as unknown as MetricsSamplerService,
    streams as unknown as LiveStreamsService,
  );
  let now = 0;
  service.now = () => now;
  const connect = (sessionIdHash = 'session-a') => {
    const socket = new FakeSocket();
    service.accept(socket.asLive(), {
      sessionIdHash,
      username: 'ada',
      role: 'admin',
      helperTicket: 'ticket',
    });
    return socket;
  };
  return {
    active,
    sampler,
    streams,
    service,
    connect,
    advance: (ms: number) => (now += ms),
  };
}

describe('parseClientMessage', () => {
  it('accepts exactly a known type and topic', () => {
    expect(parseClientMessage(JSON.stringify(SUBSCRIBE))).toEqual(SUBSCRIBE);
  });

  it.each([
    ['not JSON', 'subscribe metrics'],
    ['an array', '[]'],
    ['an unknown topic', '{"type":"subscribe","topic":"logs.all"}'],
    ['an unknown type', '{"type":"publish","topic":"metrics.live"}'],
    ['an extra field', '{"type":"subscribe","topic":"metrics.live","x":1}'],
    ['a missing field', '{"type":"subscribe"}'],
    [
      'an unknown stream kind',
      '{"type":"streamOpen","id":"a","kind":"shell","params":{}}',
    ],
    [
      'a stream id with odd characters',
      '{"type":"streamOpen","id":"a b","kind":"journal","params":{}}',
    ],
    [
      'nested stream params',
      '{"type":"streamOpen","id":"a","kind":"journal","params":{"unit":{"x":1}}}',
    ],
    ['a stream close with extras', '{"type":"streamClose","id":"a","x":1}'],
  ])('rejects %s', (_label, text) => {
    expect(parseClientMessage(text)).toBeUndefined();
  });
});

describe('stream messages', () => {
  it('parses a stream open and close', () => {
    const open = {
      type: 'streamOpen',
      id: 'journal-1',
      kind: 'journal',
      params: { unit: 'nginx', lines: 300 },
    };
    expect(parseClientMessage(JSON.stringify(open))).toEqual(open);
    expect(
      parseClientMessage('{"type":"streamClose","id":"journal-1"}'),
    ).toEqual({ type: 'streamClose', id: 'journal-1' });
  });
});

describe('LiveConnectionsService', () => {
  it('hands stream messages to the streams service and closes them with the socket', () => {
    const { streams, connect } = setup();
    const socket = connect();
    socket.receive({
      type: 'streamOpen',
      id: 's1',
      kind: 'containerStats',
      params: {},
    });
    expect(streams.open).toHaveBeenCalledWith(
      expect.objectContaining({ username: 'ada', role: 'admin' }),
      's1',
      'containerStats',
      {},
    );
    socket.receive({ type: 'streamClose', id: 's1' });
    expect(streams.close).toHaveBeenCalledTimes(1);
    socket.emit('close');
    expect(streams.closeAll).toHaveBeenCalledTimes(1);
  });


  it('starts the fast sampler only while someone wants metrics', () => {
    const { sampler, connect } = setup();
    const socket = connect();
    expect(sampler.listeners.size).toBe(0);

    socket.receive(SUBSCRIBE);
    expect(sampler.listeners.size).toBe(1);

    socket.receive({ type: 'unsubscribe', topic: 'metrics.live' });
    expect(sampler.listeners.size).toBe(0);
  });

  it('sends the latest snapshot straight after a subscribe', () => {
    const { sampler, connect } = setup();
    sampler.latest = SNAPSHOT;
    const socket = connect();
    socket.receive(SUBSCRIBE);
    expect(socket.sent).toEqual([
      { type: 'event', topic: 'metrics.live', data: SNAPSHOT },
    ]);
  });

  it('broadcasts snapshots to subscribers only', () => {
    const { sampler, connect } = setup();
    const watching = connect();
    const idle = connect('session-b');
    watching.receive(SUBSCRIBE);
    sampler.emit(SNAPSHOT);
    expect(watching.sent).toHaveLength(1);
    expect(idle.sent).toHaveLength(0);
  });

  it('skips a client that has fallen far behind instead of buffering more', () => {
    const { sampler, connect } = setup();
    const slow = connect();
    slow.receive(SUBSCRIBE);
    slow.bufferedAmount = LIVE_MAX_BUFFERED_BYTES + 1;
    sampler.emit(SNAPSHOT);
    expect(slow.sent).toHaveLength(0);
  });

  it('stops the fast sampler when the last subscriber disconnects', () => {
    const { sampler, service, connect } = setup();
    const socket = connect();
    socket.receive(SUBSCRIBE);
    socket.emit('close');
    expect(service.size).toBe(0);
    expect(sampler.listeners.size).toBe(0);
  });

  it('answers an unknown message with an error and keeps the socket', () => {
    const { connect } = setup();
    const socket = connect();
    socket.receive({ type: 'subscribe', topic: 'secrets' });
    expect(socket.sent).toEqual([
      { type: 'error', message: 'Unknown message.' },
    ]);
    expect(socket.closed).toBeUndefined();
  });

  it('closes a client that floods messages', () => {
    const { connect } = setup();
    const socket = connect();
    for (let i = 0; i <= LIVE_MESSAGE_LIMIT; i++) socket.receive(SUBSCRIBE);
    expect(socket.closed?.code).toBe(LIVE_CLOSE.policy);
  });

  it('lets the message budget refill over time', () => {
    const { connect, advance } = setup();
    const socket = connect();
    for (let i = 0; i < LIVE_MESSAGE_LIMIT; i++) socket.receive(SUBSCRIBE);
    advance(60_000);
    socket.receive(SUBSCRIBE);
    expect(socket.closed).toBeUndefined();
  });

  it('caps sockets per session', () => {
    const { connect } = setup();
    for (let i = 0; i < LIVE_MAX_SOCKETS_PER_SESSION; i++) connect();
    const extra = connect();
    expect(extra.closed?.code).toBe(LIVE_CLOSE.tryAgainLater);
  });

  it('closes sockets whose session ended, with the code that sends the user to login', () => {
    const { active, service, connect } = setup();
    const socket = connect();
    active.delete('session-a');
    service.sweep();
    expect(socket.closed?.code).toBe(LIVE_CLOSE.sessionEnded);
    expect(service.size).toBe(0);
  });

  it('drops a socket that never answered the last ping', () => {
    const { service, connect } = setup();
    const alive = connect();
    const dead = connect('session-b');
    service.sweep();
    expect(alive.pings).toBe(1);
    alive.emit('pong');
    service.sweep();
    expect(dead.terminated).toBe(true);
    expect(alive.terminated).toBe(false);
    expect(service.size).toBe(1);
  });

  it('closes everything on shutdown', () => {
    const { sampler, service, connect } = setup();
    const socket = connect();
    socket.receive(SUBSCRIBE);
    service.onModuleDestroy();
    expect(socket.closed?.code).toBe(LIVE_CLOSE.goingAway);
    expect(sampler.listeners.size).toBe(0);
  });
});
