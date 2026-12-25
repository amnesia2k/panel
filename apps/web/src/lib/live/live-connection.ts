import { notifySessionExpired } from "@/lib/api/clients";
import { basePath } from "@/lib/base-path";

/** Close codes the API uses (ENDPOINTS.md › Live socket). */
const CLOSE_SESSION_ENDED = 4001;
const CLOSE_POLICY = 1008;

/** Reconnect backoff: 1 s, 2 s, 4 s … capped at 30 s, so a restarting panel isn't hammered. */
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
/** After a policy close the client misbehaved; wait longer before trying again. */
const POLICY_RETRY_MS = 60_000;
/** How long the socket stays open after its last user leaves, so moving between pages doesn't reconnect. */
const IDLE_CLOSE_MS = 5_000;

export type LiveStatus = "connecting" | "live" | "offline";

export type StreamKind = "journal" | "logFile" | "containerLogs" | "containerStats" | "job";
export type StreamParams = Record<string, string | number | boolean>;

export interface StreamHandlers {
  /** New data; its shape is the REST answer the stream replaces. */
  onData: (data: unknown) => void;
  /** Whether the stream is carrying data right now; false means poll instead. */
  onLive?: (live: boolean) => void;
  /** One read failed on the server; the stream keeps trying. */
  onError?: (message: string) => void;
  /** The stream stopped for good (finished, refused). */
  onEnd?: (reason: string, code?: number) => void;
}

interface StreamEntry {
  kind: StreamKind;
  /** Read at each (re)open, so a reconnect resumes from the latest cursor. */
  params: () => StreamParams;
  handlers: StreamHandlers;
  live: boolean;
}

/** wss://host/<base>/api/v1/live, same origin so the session cookie goes along. */
export function liveSocketUrl(location: Pick<Location, "protocol" | "host">, base: string): string {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${location.host}${base}/api/v1/live`;
}

/** Delay before reconnect attempt `attempt` (0-based). */
export function reconnectDelay(attempt: number): number {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** attempt);
}

/**
 * One live socket per tab, shared by everything that wants live data: the
 * dashboard's metrics topic and the pages' streams (logs, container stats,
 * job output). Opened when the first user arrives, closed shortly after the
 * last one leaves; reconnects with backoff, and re-subscribes and re-opens
 * every stream after a reconnect.
 */
class LiveConnection {
  private socket?: WebSocket;
  private status: LiveStatus = "offline";
  private attempt = 0;
  private retryTimer?: number;
  private idleTimer?: number;
  private nextId = 0;
  private readonly statusListeners = new Set<(status: LiveStatus) => void>();
  private readonly topics = new Map<string, Set<(data: unknown) => void>>();
  private readonly streams = new Map<string, StreamEntry>();

  subscribe(topic: string, onEvent: (data: unknown) => void, onStatus: (status: LiveStatus) => void): () => void {
    let listeners = this.topics.get(topic);
    if (!listeners) {
      listeners = new Set();
      this.topics.set(topic, listeners);
      this.sendIfOpen({ type: "subscribe", topic });
    }
    listeners.add(onEvent);
    this.statusListeners.add(onStatus);
    onStatus(this.status);
    this.retain();
    return () => {
      listeners.delete(onEvent);
      this.statusListeners.delete(onStatus);
      if (listeners.size === 0) {
        this.topics.delete(topic);
        this.sendIfOpen({ type: "unsubscribe", topic });
      }
      this.release();
    };
  }

  openStream(kind: StreamKind, params: () => StreamParams, handlers: StreamHandlers): () => void {
    const id = `s${++this.nextId}`;
    const entry: StreamEntry = { kind, params, handlers, live: false };
    this.streams.set(id, entry);
    this.retain();
    if (this.status === "live") this.sendOpen(id, entry);
    else handlers.onLive?.(false);
    return () => {
      if (!this.streams.delete(id)) return;
      this.sendIfOpen({ type: "streamClose", id });
      this.release();
    };
  }

  private retain() {
    window.clearTimeout(this.idleTimer);
    if (!this.socket && this.retryTimer === undefined) this.open();
  }

  private release() {
    if (this.topics.size > 0 || this.streams.size > 0) return;
    window.clearTimeout(this.idleTimer);
    this.idleTimer = window.setTimeout(() => this.shutdown(), IDLE_CLOSE_MS);
  }

  private shutdown() {
    window.clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    const socket = this.socket;
    this.socket = undefined;
    socket?.close(1000, "Left the page");
    this.setStatus("offline");
  }

  private open() {
    this.retryTimer = undefined;
    this.setStatus("connecting");
    const socket = new WebSocket(liveSocketUrl(window.location, basePath()));
    this.socket = socket;
    socket.onopen = () => {
      this.attempt = 0;
      for (const topic of this.topics.keys()) socket.send(JSON.stringify({ type: "subscribe", topic }));
      for (const [id, entry] of this.streams) this.sendOpen(id, entry);
      this.setStatus("live");
    };
    socket.onmessage = (event: MessageEvent<unknown>) => {
      if (typeof event.data === "string") this.dispatch(safeJson(event.data));
    };
    socket.onclose = (event) => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      for (const entry of this.streams.values()) this.setLive(entry, false);
      this.setStatus("offline");
      if (event.code === CLOSE_SESSION_ENDED) {
        notifySessionExpired();
        return;
      }
      if (this.topics.size === 0 && this.streams.size === 0) return;
      const delay = event.code === CLOSE_POLICY ? POLICY_RETRY_MS : reconnectDelay(this.attempt++);
      this.retryTimer = window.setTimeout(() => this.open(), delay);
    };
  }

  private sendOpen(id: string, entry: StreamEntry) {
    this.sendIfOpen({ type: "streamOpen", id, kind: entry.kind, params: entry.params() });
    this.setLive(entry, true);
  }

  private dispatch(message: unknown) {
    if (typeof message !== "object" || message === null) return;
    const m = message as Record<string, unknown>;
    if (m.type === "event" && typeof m.topic === "string") {
      for (const listener of this.topics.get(m.topic) ?? []) listener(m.data);
      return;
    }
    const entry = typeof m.id === "string" ? this.streams.get(m.id) : undefined;
    if (!entry) return;
    if (m.type === "stream") {
      entry.handlers.onData(m.data);
    } else if (m.type === "streamError" && typeof m.message === "string") {
      entry.handlers.onError?.(m.message);
    } else if (m.type === "streamEnd") {
      this.streams.delete(m.id as string);
      this.setLive(entry, false);
      entry.handlers.onEnd?.(typeof m.reason === "string" ? m.reason : "", typeof m.code === "number" ? m.code : undefined);
      this.release();
    }
  }

  private setLive(entry: StreamEntry, live: boolean) {
    if (entry.live === live) return;
    entry.live = live;
    entry.handlers.onLive?.(live);
  }

  private setStatus(status: LiveStatus) {
    if (this.status === status) return;
    this.status = status;
    for (const listener of this.statusListeners) listener(status);
  }

  private sendIfOpen(message: unknown) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }
}

let shared: LiveConnection | undefined;

function connection(): LiveConnection {
  shared ??= new LiveConnection();
  return shared;
}

/** Subscribes to a push topic (metrics.live). Returns the function that stops it. */
export function subscribeTopic(topic: string, onEvent: (data: unknown) => void, onStatus: (status: LiveStatus) => void): () => void {
  return connection().subscribe(topic, onEvent, onStatus);
}

/**
 * Opens a stream on the shared socket. `params` is read again on every
 * reconnect, so it should return the latest cursor. While the socket is
 * down `onLive(false)` is called and the caller polls instead.
 */
export function openStream(kind: StreamKind, params: () => StreamParams, handlers: StreamHandlers): () => void {
  return connection().openStream(kind, params, handlers);
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
