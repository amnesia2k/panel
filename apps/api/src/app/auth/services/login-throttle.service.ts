import { Injectable } from '@nestjs/common';
import { LOGIN_THROTTLE } from '../auth.constants';
import {
  recordFailure,
  retryAfterMs,
  type BackoffRule,
  type BackoffState,
} from '../domain/login-backoff';

const IP_RULE: BackoffRule = { ...LOGIN_THROTTLE, ...LOGIN_THROTTLE.ip };
const USERNAME_RULE: BackoffRule = {
  ...LOGIN_THROTTLE,
  ...LOGIN_THROTTLE.username,
};

/**
 * Per-IP and per-username login backoff, in memory. One API process serves
 * the panel, so there is nothing to share; a restart forgets the counts, and
 * the helper's own limiter plus PAM still apply.
 */
@Injectable()
export class LoginThrottleService {
  private readonly states = new Map<string, BackoffState>();
  /** The clock, swappable in tests. */
  now: () => number = () => Date.now();

  /** Milliseconds until this IP and username may try again (0: now). */
  retryAfterMs(ip: string, username: string): number {
    const now = this.now();
    return Math.max(
      retryAfterMs(this.states.get(ipKey(ip)), now),
      retryAfterMs(this.states.get(userKey(username)), now),
    );
  }

  recordFailure(ip: string, username: string): void {
    const now = this.now();
    if (this.states.size >= LOGIN_THROTTLE.maxKeys) this.prune(now);
    this.states.set(
      ipKey(ip),
      recordFailure(this.states.get(ipKey(ip)), now, IP_RULE),
    );
    this.states.set(
      userKey(username),
      recordFailure(this.states.get(userKey(username)), now, USERNAME_RULE),
    );
  }

  recordSuccess(ip: string, username: string): void {
    this.states.delete(ipKey(ip));
    this.states.delete(userKey(username));
  }

  private prune(now: number): void {
    for (const [key, state] of this.states) {
      if (now - state.lastFailureAt >= LOGIN_THROTTLE.resetAfterMs)
        this.states.delete(key);
    }
    // Still full: start over rather than grow without bound.
    if (this.states.size >= LOGIN_THROTTLE.maxKeys) this.states.clear();
  }
}

const ipKey = (ip: string) => `ip:${ip}`;
const userKey = (username: string) => `user:${username}`;
