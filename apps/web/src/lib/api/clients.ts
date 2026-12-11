import axios from "axios";
import { basePath } from "@/lib/base-path";

/** Requests that never retry or wait longer than this. */
const REQUEST_TIMEOUT_MS = 15_000;

/**
 * The one HTTP client. Same origin as the page, so the session cookie (from
 * Phase 1) travels automatically and no token is ever held in JavaScript.
 */
export const api = axios.create({
  baseURL: `${basePath()}/api/v1`,
  timeout: REQUEST_TIMEOUT_MS,
  withCredentials: true,
  headers: { Accept: "application/json" },
});
