import {
  recordFailure,
  retryAfterMs,
  type BackoffState,
} from './login-backoff';

const rule = {
  freeFailures: 3,
  baseLockoutMs: 1_000,
  maxLockoutMs: 8_000,
  resetAfterMs: 60_000,
};

function failTimes(n: number, now = 0): BackoffState | undefined {
  let state: BackoffState | undefined;
  for (let i = 0; i < n; i++) state = recordFailure(state, now, rule);
  return state;
}

describe('login backoff', () => {
  it('allows the free failures without a lockout', () => {
    expect(retryAfterMs(failTimes(3), 0)).toBe(0);
  });

  it('doubles the lockout after the free failures, up to the cap', () => {
    expect(retryAfterMs(failTimes(4), 0)).toBe(1_000);
    expect(retryAfterMs(failTimes(5), 0)).toBe(2_000);
    expect(retryAfterMs(failTimes(6), 0)).toBe(4_000);
    expect(retryAfterMs(failTimes(20), 0)).toBe(8_000);
  });

  it('forgets old failures', () => {
    const state = failTimes(6, 0);
    const later = recordFailure(state, 60_000, rule);
    expect(later.failures).toBe(1);
    expect(retryAfterMs(later, 60_000)).toBe(0);
  });
});
