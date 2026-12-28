/**
 * The browser terminal's stream (PLAN.md 5.12): one WebSocket per terminal,
 * binary frames both ways, separate from the live socket. Why separate: the
 * live socket's messages are small JSON (subscribe, stream filters), while
 * a terminal is a stream of raw bytes that must not wait behind them.
 */
export const TERMINAL_SOCKET_PATH = '/api/v1/terminals/:id/stream';

/** What the helper's terminal.open returns: 16 random bytes in hex. */
export const TERMINAL_ID_PATTERN = /^[a-f0-9]{32}$/;

/**
 * A stream ticket is used within this long or not at all. The page asks
 * for it right before it connects; a ticket that leaks into a log or a
 * history entry is dead by the time anyone reads it.
 */
export const STREAM_TICKET_TTL_MS = 30_000;
/** Bounds the tickets waiting to be used, if a page asks and never connects. */
export const STREAM_TICKET_MAX = 200;

/**
 * Output waits in the API while the browser is behind (a `yes`, `cat` of a
 * huge file, a slow phone link). Past HIGH the helper's stream is paused,
 * which makes the helper stop reading the PTY, which makes the program
 * stop writing: nothing piles up anywhere. It resumes under LOW.
 */
export const OUTPUT_HIGH_WATER_BYTES = 256 * 1024;
export const OUTPUT_LOW_WATER_BYTES = 64 * 1024;
/** How often a paused stream checks whether the browser caught up. */
export const OUTPUT_DRAIN_CHECK_MS = 25;

/**
 * Typing the helper hasn't taken yet. A person can't type this much; a
 * client that sends it is flooding, and is closed.
 */
export const INPUT_MAX_PENDING_BYTES = 1024 * 1024;

/**
 * Typing counts as panel activity, written back at most this often (the
 * same rate as an ordinary request touches the session).
 */
export const ACTIVITY_TOUCH_INTERVAL_MS = 60_000;

/**
 * Every interval each terminal socket is pinged (a proxy in between would
 * close a quiet one) and its session re-checked, so a logout or an idle
 * timeout closes it within this time even if the helper said nothing.
 */
export const TERMINAL_HOUSEKEEPING_MS = 15_000;

/**
 * Open terminal streams. The helper allows 10 terminals per server and 4
 * per person; this leaves room for a reconnect overlapping the old socket.
 */
export const TERMINAL_MAX_STREAMS = 20;
export const TERMINAL_MAX_STREAMS_PER_SESSION = 8;

/** Control frames from the browser are tiny JSON (a resize). */
export const CONTROL_FRAME_MAX_BYTES = 256;

/** Close codes the terminal page acts on (ENDPOINTS.md › Browser terminal). */
export const TERMINAL_CLOSE = {
  /** The terminal ended: the shell exited, it was closed, or it idled out. */
  ended: 1000,
  /** The API is restarting: reconnect. */
  goingAway: 1001,
  /** A message that isn't a frame this socket takes. */
  policy: 1008,
  /** The helper isn't answering: reconnect later. */
  helperUnavailable: 1011,
  /** Too many streams open: reconnect later. */
  tryAgainLater: 1013,
  /** The panel session ended (logout, idle, expiry): go to the login page. */
  sessionEnded: 4001,
  /** The helper refused (wrong resume key, terminal turned off for you). */
  refused: 4003,
  /** No such terminal (any more). */
  notFound: 4004,
  /** Another tab or browser window took the terminal over. */
  takenOver: 4008,
} as const;
