import { randomBytes } from 'node:crypto';
import { hashToken } from '../../auth/domain/tokens';

/** What a stream ticket lets one WebSocket do. */
export interface StreamGrant {
  /** The panel session it was issued to; another session's cookie can't use it. */
  sessionIdHash: string;
  terminalId: string;
  /** Handed to the helper's terminal.attach, which checks it. */
  resumeKey: string;
}

interface StoredGrant extends StreamGrant {
  expiresAt: number;
}

/** 256 bits, like session ids. */
const TICKET_BYTES = 32;

/**
 * One-time tickets for terminal streams. The WebSocket handshake can't
 * carry the CSRF header, so the CSRF-protected POST that opens or
 * reattaches a terminal issues a ticket, and the socket must bring it
 * within the TTL. Kept by hash, used once, only by the session it was
 * issued to.
 */
export class StreamTickets {
  private readonly grants = new Map<string, StoredGrant>();

  constructor(
    private readonly ttlMs: number,
    private readonly max: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  issue(grant: StreamGrant): string {
    this.sweep();
    if (this.grants.size >= this.max) {
      // The oldest goes first: Maps keep insertion order.
      const oldest = this.grants.keys().next().value;
      if (oldest !== undefined) this.grants.delete(oldest);
    }
    const ticket = randomBytes(TICKET_BYTES).toString('base64url');
    this.grants.set(hashToken(ticket), {
      ...grant,
      expiresAt: this.now() + this.ttlMs,
    });
    return ticket;
  }

  /**
   * The grant for a ticket, once. A ticket from another session, for
   * another terminal or past its TTL gives nothing, and is spent anyway
   * so it can't be tried again.
   */
  consume(
    ticket: string,
    sessionIdHash: string,
    terminalId: string,
  ): StreamGrant | undefined {
    if (!ticket) return undefined;
    const key = hashToken(ticket);
    const grant = this.grants.get(key);
    if (!grant) return undefined;
    this.grants.delete(key);
    if (grant.expiresAt <= this.now()) return undefined;
    if (grant.sessionIdHash !== sessionIdHash) return undefined;
    if (grant.terminalId !== terminalId) return undefined;
    return {
      sessionIdHash: grant.sessionIdHash,
      terminalId: grant.terminalId,
      resumeKey: grant.resumeKey,
    };
  }

  get size(): number {
    return this.grants.size;
  }

  private sweep(): void {
    const now = this.now();
    for (const [key, grant] of this.grants) {
      if (grant.expiresAt <= now) this.grants.delete(key);
    }
  }
}
