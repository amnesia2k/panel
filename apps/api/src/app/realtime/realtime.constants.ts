/** Path of the live socket, under the install's base path. */
export const LIVE_SOCKET_PATH = '/api/v1/live';

/** Topics a client may subscribe to. */
export const LIVE_TOPICS = ['metrics.live'] as const;
export type LiveTopic = (typeof LIVE_TOPICS)[number];

/** Client messages are tiny ({"type":"subscribe","topic":"…"}); anything bigger is abuse. */
export const LIVE_MAX_MESSAGE_BYTES = 1024;

/**
 * At most this many client messages per window. A real dashboard sends one
 * or two; a client that floods is closed instead of being parsed forever.
 */
export const LIVE_MESSAGE_LIMIT = 20;
export const LIVE_MESSAGE_WINDOW_MS = 10_000;

/** Several tabs per session are normal; dozens are not. */
export const LIVE_MAX_SOCKETS_PER_SESSION = 8;
/** Bounds memory if many sessions connect at once. */
export const LIVE_MAX_SOCKETS = 100;

/**
 * Every interval: ping each socket (closing ones that never answered the
 * last ping, e.g. a laptop that went to sleep) and re-check each session,
 * so logging out or idling out closes the socket within this time.
 */
export const LIVE_HOUSEKEEPING_INTERVAL_MS = 30_000;

/**
 * A client this far behind (slow link, frozen tab) skips snapshots rather
 * than letting unsent data pile up in the API's memory.
 */
export const LIVE_MAX_BUFFERED_BYTES = 1024 * 1024;

/** Close codes. 4xxx are ours; the web app acts on them. */
export const LIVE_CLOSE = {
  /** Shutting down or restarting: reconnect with backoff. */
  goingAway: 1001,
  /** Bad message or flooding: don't reconnect straight away. */
  policy: 1008,
  /** Too many sockets: reconnect later. */
  tryAgainLater: 1013,
  /** The session ended (logout, idle, expiry): go to the login page. */
  sessionEnded: 4001,
} as const;
