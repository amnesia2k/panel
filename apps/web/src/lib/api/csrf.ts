/**
 * The session's CSRF token, held in memory only. It arrives with login and
 * GET /auth/session and goes back as X-CSRF-Token on every mutating request.
 * A page reload loses it and the session query fetches it again.
 */
let csrfToken: string | undefined;

export function setCsrfToken(token: string | undefined): void {
  csrfToken = token;
}

export function getCsrfToken(): string | undefined {
  return csrfToken;
}
