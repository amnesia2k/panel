/**
 * Whether a browser's Origin header names this host. The web app is served
 * by the API itself, so any other origin is another site acting through the
 * user's browser (CSRF, or cross-site WebSocket hijacking).
 *
 * `host` is the Host the request arrived for, as Fastify reports it (behind
 * a trusted proxy, X-Forwarded-Host).
 */
export function isSameOrigin(origin: string, host: string): boolean {
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
