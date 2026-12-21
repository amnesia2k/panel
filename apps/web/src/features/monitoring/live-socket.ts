import { notifySessionExpired } from "@/lib/api/clients";
import { basePath } from "@/lib/base-path";
import { liveMessageSchema, type MetricSnapshot } from "./monitoring-contracts";

/** Close codes the API uses (ENDPOINTS.md › Live socket). */
const CLOSE_SESSION_ENDED = 4001;
const CLOSE_POLICY = 1008;

/** Reconnect backoff: 1 s, 2 s, 4 s … capped at 30 s, so a restarting panel isn't hammered. */
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
/** After a policy close the client misbehaved; wait longer before trying again. */
const POLICY_RETRY_MS = 60_000;

export type LiveStatus = "connecting" | "live" | "offline";

interface LiveMetricsHandlers {
  onSnapshot: (snapshot: MetricSnapshot) => void;
  onStatus: (status: LiveStatus) => void;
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
 * Subscribes to live metrics and keeps the socket up: reconnects with
 * backoff, and sends the user to the login page when the API says the
 * session ended. Returns the function that stops it.
 */
export function connectLiveMetrics(handlers: LiveMetricsHandlers): () => void {
  let socket: WebSocket | undefined;
  let attempt = 0;
  let retryTimer: number | undefined;
  let stopped = false;

  const scheduleRetry = (delayMs: number) => {
    handlers.onStatus("offline");
    retryTimer = window.setTimeout(open, delayMs);
  };

  function open() {
    if (stopped) return;
    handlers.onStatus("connecting");
    socket = new WebSocket(liveSocketUrl(window.location, basePath()));
    socket.onopen = () => {
      attempt = 0;
      handlers.onStatus("live");
      socket?.send(JSON.stringify({ type: "subscribe", topic: "metrics.live" }));
    };
    socket.onmessage = (event: MessageEvent<unknown>) => {
      if (typeof event.data !== "string") return;
      const parsed = liveMessageSchema.safeParse(safeJson(event.data));
      if (parsed.success && parsed.data.type === "event") handlers.onSnapshot(parsed.data.data);
    };
    socket.onclose = (event) => {
      socket = undefined;
      if (stopped) return;
      if (event.code === CLOSE_SESSION_ENDED) {
        handlers.onStatus("offline");
        notifySessionExpired();
        return;
      }
      scheduleRetry(event.code === CLOSE_POLICY ? POLICY_RETRY_MS : reconnectDelay(attempt++));
    };
  }

  open();
  return () => {
    stopped = true;
    window.clearTimeout(retryTimer);
    socket?.close(1000, "Left the page");
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
