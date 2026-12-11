import { QueryClient } from "@tanstack/react-query";
import { ApiRequestError } from "./api/request";

const STALE_TIME_MS = 30_000;
const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([0, 408, 429]);

/**
 * Retry once, and only when retrying can help: no answer, timeouts, rate
 * limits, server errors. Never for contract errors or 4xx (the same request
 * will fail the same way).
 */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= 1) return false;
  if (!(error instanceof ApiRequestError)) return false;
  return RETRYABLE_STATUSES.has(error.status) || error.status >= 500;
}

/** The app's QueryClient with the playbook defaults. */
export function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: shouldRetry, staleTime: STALE_TIME_MS, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
}
