/**
 * The code editor's language-server stream: server to browser over its own
 * WebSocket route, browser to server over REST (POST .../messages).
 *
 * Why its own route and not the live socket: the live socket takes 1 KB
 * frames (subscribe/unsubscribe), while an opened file goes to the server
 * whole. Why REST upstream: the global WebSocket frame limit stays small,
 * and REST brings the CSRF, session and role guards with it. The stream is
 * one channel with its own id, so it folds into a multiplexed socket by
 * tagging its frames with that id.
 */
export const LSP_SOCKET_PATH = '/api/v1/editor/lsp/:id/stream';

/** What the helper's lsp.start returns: 16 random bytes in hex. */
export const LSP_ID_PATTERN = /^[a-f0-9]{32}$/;

/**
 * Each long poll waits this long for the server to say something. Kept
 * under the helper connection's timeout (helper.timeout_ms, 30 s by
 * default) with room to answer.
 */
export const LSP_POLL_MS = 15_000;
export const LSP_POLL_HEADROOM_MS = 5_000;

/** A browser this far behind (slow link, frozen tab) is waited for before more is read. */
export const LSP_MAX_BUFFERED_BYTES = 2 * 1024 * 1024;
export const LSP_BACKPRESSURE_WAIT_MS = 100;

/** After a failed poll (helper restarting), wait before the next. */
export const LSP_RETRY_MS = 1_000;

/** Two servers per editor tab; a few tabs per session at most. */
export const LSP_MAX_STREAMS_PER_SESSION = 8;
export const LSP_MAX_STREAMS = 24;

/** The most messages in one POST: a burst of edits, not a flood. */
export const LSP_MAX_BATCH = 200;
/**
 * One message's largest size. The editor only gives the server files up to
 * 256 KB, which JSON-escaped and wrapped stay under this and under the
 * helper's 1 MB request line.
 */
export const LSP_MAX_MESSAGE_CHARS = 900_000;
