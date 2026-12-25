import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { WebSocket } from 'ws';
import type { Role } from '../../../common/auth/request-session';
import { SessionsService } from '../../auth/services/sessions.service';
import type { MetricSnapshot } from '../../monitoring/domain/metric-snapshot';
import { MetricsSamplerService } from '../../monitoring/services/metrics-sampler.service';
import {
  parseClientMessage,
  type ServerMessage,
} from '../domain/live-messages';
import { LiveStreamsService, type StreamOwner } from './live-streams.service';
import {
  LIVE_CLOSE,
  LIVE_HOUSEKEEPING_INTERVAL_MS,
  LIVE_MAX_BUFFERED_BYTES,
  LIVE_MAX_SOCKETS,
  LIVE_MAX_SOCKETS_PER_SESSION,
  LIVE_MESSAGE_LIMIT,
  LIVE_MESSAGE_WINDOW_MS,
  type LiveTopic,
} from '../realtime.constants';

/** The parts of a ws WebSocket this service uses; tests pass a fake. */
export type LiveSocket = Pick<
  WebSocket,
  | 'readyState'
  | 'bufferedAmount'
  | 'send'
  | 'close'
  | 'ping'
  | 'terminate'
  | 'on'
>;

/** WebSocket.OPEN, without importing the runtime class into tests. */
const OPEN = 1;

interface LiveClient extends StreamOwner {
  socket: LiveSocket;
  sessionIdHash: string;
  topics: Set<LiveTopic>;
  /** Cleared on ping, set on pong; still false next round means gone. */
  isAlive: boolean;
  windowStartedAt: number;
  messagesInWindow: number;
}

/** Who is on the other end of a new socket (already authenticated). */
export interface LiveIdentity {
  sessionIdHash: string;
  username: string;
  role: Role;
  /** For the streams' helper calls; never sent to the browser. */
  helperTicket: string;
}

/**
 * Every open live socket: subscriptions, streams, limits, heartbeats and
 * session checks. Push-only: clients subscribe to topics or open read-only
 * streams (LiveStreamsService) and receive data; all changes still go
 * through REST (ARCHITECTURE.md › Realtime).
 *
 * The sampler is subscribed to only while at least one socket wants
 * metrics, which is what switches it to its 2-second rate.
 */
@Injectable()
export class LiveConnectionsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LiveConnectionsService.name);
  private readonly clients = new Set<LiveClient>();
  private stopMetrics?: () => void;
  private housekeeping?: NodeJS.Timeout;
  /** The clock, swappable in tests. */
  now: () => number = () => Date.now();

  constructor(
    private readonly sessions: SessionsService,
    private readonly sampler: MetricsSamplerService,
    private readonly streams: LiveStreamsService,
  ) {}

  onModuleInit(): void {
    this.housekeeping = setInterval(
      () => this.sweep(),
      LIVE_HOUSEKEEPING_INTERVAL_MS,
    );
    this.housekeeping.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.housekeeping);
    for (const client of this.clients) {
      client.socket.close(LIVE_CLOSE.goingAway, 'Panel is restarting');
    }
    this.clients.clear();
    this.updateMetricsSubscription();
  }

  /** How many sockets are open (for tests and logs). */
  get size(): number {
    return this.clients.size;
  }

  /** Takes over a socket whose handshake passed the gateway's checks. */
  accept(socket: LiveSocket, identity: LiveIdentity): void {
    const rejection = this.capacityProblem(identity.sessionIdHash);
    if (rejection) {
      socket.close(LIVE_CLOSE.tryAgainLater, rejection);
      return;
    }
    const client: LiveClient = {
      socket,
      sessionIdHash: identity.sessionIdHash,
      username: identity.username,
      role: identity.role,
      helperTicket: identity.helperTicket,
      topics: new Set(),
      isAlive: true,
      windowStartedAt: this.now(),
      messagesInWindow: 0,
      isBackedUp: () => socket.bufferedAmount > LIVE_MAX_BUFFERED_BYTES,
      send: (message) => this.send(client, message),
    };
    this.clients.add(client);
    socket.on('message', (data, isBinary) =>
      this.onMessage(client, isBinary ? '' : rawText(data)),
    );
    socket.on('pong', () => {
      client.isAlive = true;
    });
    socket.on('close', () => this.remove(client));
    socket.on('error', () => this.remove(client));
  }

  /** Pings every socket and closes the dead and the logged-out. */
  sweep(): void {
    for (const client of this.clients) {
      if (!this.sessions.isActive(client.sessionIdHash)) {
        client.socket.close(LIVE_CLOSE.sessionEnded, 'Session ended');
        this.remove(client);
        continue;
      }
      if (!client.isAlive) {
        client.socket.terminate();
        this.remove(client);
        continue;
      }
      client.isAlive = false;
      client.socket.ping();
    }
  }

  private capacityProblem(sessionIdHash: string): string | undefined {
    if (this.clients.size >= LIVE_MAX_SOCKETS) return 'Too many connections';
    let forSession = 0;
    for (const client of this.clients) {
      if (client.sessionIdHash === sessionIdHash) forSession++;
    }
    return forSession >= LIVE_MAX_SOCKETS_PER_SESSION
      ? 'Too many tabs open'
      : undefined;
  }

  private onMessage(client: LiveClient, text: string): void {
    if (this.isFlooding(client)) {
      client.socket.close(LIVE_CLOSE.policy, 'Too many messages');
      this.remove(client);
      return;
    }
    const message = parseClientMessage(text);
    if (!message) {
      this.send(client, { type: 'error', message: 'Unknown message.' });
      return;
    }
    if (message.type === 'streamOpen') {
      void this.streams.open(client, message.id, message.kind, message.params);
      return;
    }
    if (message.type === 'streamClose') {
      this.streams.close(client, message.id);
      return;
    }
    if (message.type === 'unsubscribe') {
      client.topics.delete(message.topic);
      this.updateMetricsSubscription();
      return;
    }
    client.topics.add(message.topic);
    this.updateMetricsSubscription();
    // Send what we have right away so the dashboard isn't blank for 2 s.
    const latest = this.sampler.current();
    if (latest)
      this.send(client, { type: 'event', topic: message.topic, data: latest });
  }

  private isFlooding(client: LiveClient): boolean {
    const now = this.now();
    if (now - client.windowStartedAt >= LIVE_MESSAGE_WINDOW_MS) {
      client.windowStartedAt = now;
      client.messagesInWindow = 0;
    }
    client.messagesInWindow++;
    return client.messagesInWindow > LIVE_MESSAGE_LIMIT;
  }

  private remove(client: LiveClient): void {
    if (!this.clients.delete(client)) return;
    this.streams.closeAll(client);
    this.updateMetricsSubscription();
  }

  private updateMetricsSubscription(): void {
    const wanted = [...this.clients].some((c) => c.topics.has('metrics.live'));
    if (wanted && !this.stopMetrics) {
      this.stopMetrics = this.sampler.subscribe((snapshot) =>
        this.broadcastMetrics(snapshot),
      );
    } else if (!wanted && this.stopMetrics) {
      this.stopMetrics();
      this.stopMetrics = undefined;
    }
  }

  private broadcastMetrics(snapshot: MetricSnapshot): void {
    // Serialized once, not once per socket.
    const text = JSON.stringify({
      type: 'event',
      topic: 'metrics.live',
      data: snapshot,
    } satisfies ServerMessage);
    for (const client of this.clients) {
      if (client.topics.has('metrics.live')) this.sendText(client, text);
    }
  }

  private send(client: LiveClient, message: ServerMessage): void {
    this.sendText(client, JSON.stringify(message));
  }

  private sendText(client: LiveClient, text: string): void {
    const { socket } = client;
    if (socket.readyState !== OPEN) return;
    if (socket.bufferedAmount > LIVE_MAX_BUFFERED_BYTES) return;
    try {
      socket.send(text);
    } catch (error: unknown) {
      this.logger.warn(
        `Live send failed: ${error instanceof Error ? error.name : 'unknown'}`,
      );
    }
  }
}

/** ws hands text frames over as a Buffer (or fragments of one). */
function rawText(data: unknown): string {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data))
    return Buffer.concat(data as Buffer[]).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return '';
}
