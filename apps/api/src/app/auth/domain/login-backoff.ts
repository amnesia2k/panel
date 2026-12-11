/** Failure history for one throttle key (an IP or a username). */
export interface BackoffState {
  failures: number;
  lastFailureAt: number;
  lockedUntil: number;
}

export interface BackoffRule {
  freeFailures: number;
  baseLockoutMs: number;
  maxLockoutMs: number;
  resetAfterMs: number;
}

/** Records one failure and returns the new state. Pure, for testing. */
export function recordFailure(
  state: BackoffState | undefined,
  now: number,
  rule: BackoffRule,
): BackoffState {
  const stale = !state || now - state.lastFailureAt >= rule.resetAfterMs;
  const failures = stale ? 1 : state.failures + 1;
  const over = failures - rule.freeFailures;
  const lockoutMs =
    over > 0
      ? Math.min(rule.baseLockoutMs * 2 ** (over - 1), rule.maxLockoutMs)
      : 0;
  return {
    failures,
    lastFailureAt: now,
    lockedUntil: lockoutMs ? now + lockoutMs : 0,
  };
}

/** Milliseconds until the key may try again (0 when it may try now). */
export function retryAfterMs(
  state: BackoffState | undefined,
  now: number,
): number {
  return state ? Math.max(0, state.lockedUntil - now) : 0;
}
