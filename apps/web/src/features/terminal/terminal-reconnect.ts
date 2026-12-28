/** Close codes of the terminal stream (ENDPOINTS.md › Browser terminal). */
export const TERMINAL_CLOSE = {
  normal: 1000,
  abnormal: 1006,
  internal: 1011,
  tryAgainLater: 1013,
  sessionEnded: 4001,
  refused: 4003,
  gone: 4004,
  takenOver: 4008,
} as const;

/** What the page does after the stream closed. */
export type CloseOutcome =
  /** The shell ended (exit, closed, idle); the reason is already in the output. */
  | "ended"
  /** The panel session is over: go to the login page. */
  | "session-ended"
  /** The ticket or the permission was refused; reconnecting won't help. */
  | "refused"
  /** The helper no longer has this terminal. */
  | "gone"
  /** Another tab attached it; this one stays put until asked. */
  | "taken-over"
  /** The connection dropped or the server is busy: reattach. */
  | "retry";

/** Maps a WebSocket close code to what happens next. */
export function closeOutcome(code: number): CloseOutcome {
  switch (code) {
    case TERMINAL_CLOSE.normal:
      return "ended";
    case TERMINAL_CLOSE.sessionEnded:
      return "session-ended";
    case TERMINAL_CLOSE.refused:
      return "refused";
    case TERMINAL_CLOSE.gone:
      return "gone";
    case TERMINAL_CLOSE.takenOver:
      return "taken-over";
    default:
      // 1006 (dropped), 1011 (helper restarting), 1013 (too many sockets)
      // and anything unexpected: the shell is still kept for 15 minutes.
      return "retry";
  }
}

/** First reattach is quick (a blip), then doubling up to 15 s. */
const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 15_000;
/**
 * The helper keeps a detached shell for 15 minutes; after that there is
 * nothing to reattach to, so the page stops trying a little before.
 */
export const RECONNECT_GIVE_UP_MS = 14 * 60_000;

/** Delay before reattach attempt `attempt` (0-based). */
export function reconnectDelay(attempt: number): number {
  return Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.max(0, attempt));
}

/** Whether to keep trying, given when the connection first dropped. */
export function shouldKeepTrying(droppedAt: number, now: number): boolean {
  return now - droppedAt < RECONNECT_GIVE_UP_MS;
}
