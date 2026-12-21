import axios, { isAxiosError } from "axios";
import { basePath } from "@/lib/base-path";
import { getCsrfToken } from "./csrf";
import { API_ERROR_CODES } from "./error-codes";

/** Requests that never retry or wait longer than this. */
const REQUEST_TIMEOUT_MS = 15_000;
const SAFE_METHODS: ReadonlySet<string> = new Set(["get", "head", "options"]);

/**
 * The one HTTP client. Same origin as the page, so the session cookie travels
 * automatically and no session secret is ever held in JavaScript.
 */
export const api = axios.create({
  baseURL: `${basePath()}/api/v1`,
  timeout: REQUEST_TIMEOUT_MS,
  withCredentials: true,
  headers: { Accept: "application/json" },
});

api.interceptors.request.use((config) => {
  const token = getCsrfToken();
  if (token && !SAFE_METHODS.has((config.method ?? "get").toLowerCase())) {
    config.headers.set("X-CSRF-Token", token);
  }
  return config;
});

type SessionExpiredHandler = () => void;
let onSessionExpired: SessionExpiredHandler | undefined;

/**
 * Registered once in main.tsx: what to do when any request finds the session
 * gone (clear the cache, go to the login page). Kept out of this module so
 * the client doesn't depend on the router.
 */
export function setSessionExpiredHandler(handler: SessionExpiredHandler): void {
  onSessionExpired = handler;
}

/** For non-HTTP channels (the live socket) that learn the session ended. */
export function notifySessionExpired(): void {
  onSessionExpired?.();
}

api.interceptors.response.use(undefined, (error: unknown) => {
  if (isAxiosError(error) && error.response?.status === 401 && hasCode(error.response.data, API_ERROR_CODES.unauthorized)) {
    onSessionExpired?.();
  }
  return Promise.reject(error instanceof Error ? error : new Error(String(error)));
});

function hasCode(body: unknown, code: number): boolean {
  if (typeof body !== "object" || body === null || !("data" in body)) return false;
  const data = (body as { data: unknown }).data;
  return typeof data === "object" && data !== null && "code" in data && (data as { code: unknown }).code === code;
}
