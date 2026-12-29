import { SESSION_IDLE_MS, SESSION_TOUCH_INTERVAL_MS } from '../auth.constants';
import { hashToken } from '../domain/tokens';
import type { RequestSession } from '../../../common/auth/request-session';
import { publicSessionId, SessionsService } from './sessions.service';
import { FakeHelper, memoryRepository, TEST_CONFIG } from './test-fakes';

const T0 = new Date('2026-01-01T12:00:00Z');
const later = (ms: number) => new Date(T0.getTime() + ms);

function setup() {
  const repo = memoryRepository();
  const helper = new FakeHelper().on('auth.session', () => ({
    user: 'alice',
    role: 'admin',
    expiresAt: later(12 * 3_600_000).toISOString(),
    lastAuthAt: T0.toISOString(),
    setupOnly: false,
  }));
  const service = new SessionsService(repo, helper, TEST_CONFIG);
  let now = T0;
  service.now = () => now;
  const created = service.create({
    username: 'alice',
    role: 'admin',
    helperTicket: 'ticket-1',
    remoteIp: '203.0.113.7',
    userAgent: 'test',
    ticketExpiresAt: later(12 * 3_600_000),
  });
  return { repo, helper, service, created, setNow: (d: Date) => (now = d) };
}

describe('SessionsService', () => {
  it('stores only a hash of the cookie value', () => {
    const { repo, created } = setup();
    expect(repo.findByIdHash(created.cookieValue)).toBeUndefined();
    expect(repo.findByIdHash(hashToken(created.cookieValue))?.username).toBe(
      'alice',
    );
  });

  it('resolves a fresh session without asking the helper', async () => {
    const { service, helper, created } = setup();
    await expect(service.resolve(created.cookieValue)).resolves.toMatchObject({
      username: 'alice',
    });
    expect(helper.calls).toHaveLength(0);
  });

  it('refreshes the helper ticket once the touch interval passes', async () => {
    const { service, helper, created, setNow } = setup();
    setNow(later(SESSION_TOUCH_INTERVAL_MS + 1));
    await service.resolve(created.cookieValue);
    expect(helper.calls).toEqual([
      { method: 'auth.session', params: {}, ticket: 'ticket-1' },
    ]);
  });

  it('ends the session when the helper no longer knows the ticket', async () => {
    const { service, helper, created, setNow, repo } = setup();
    helper.fail('auth.session', 'unauthenticated');
    setNow(later(SESSION_TOUCH_INTERVAL_MS + 1));
    await expect(service.resolve(created.cookieValue)).resolves.toBeUndefined();
    expect(repo.findByIdHash(created.session.idHash)).toBeUndefined();
  });

  it('keeps the session when the helper is merely unreachable', async () => {
    const { service, helper, created, setNow } = setup();
    helper.fail('auth.session', 'unreachable');
    setNow(later(SESSION_TOUCH_INTERVAL_MS + 1));
    await expect(service.resolve(created.cookieValue)).resolves.toBeDefined();
  });

  it('expires idle sessions', async () => {
    const { service, created, setNow } = setup();
    setNow(later(SESSION_IDLE_MS));
    await expect(service.resolve(created.cookieValue)).resolves.toBeUndefined();
  });

  it('checks a session for long-lived sockets without extending it', () => {
    const { service, created, setNow, repo } = setup();
    setNow(later(SESSION_IDLE_MS - 1));
    expect(service.isActive(created.session.idHash)).toBe(true);
    expect(repo.findByIdHash(created.session.idHash)?.lastSeenAt).toEqual(T0);
    setNow(later(SESSION_IDLE_MS));
    expect(service.isActive(created.session.idHash)).toBe(false);
    expect(service.isActive('unknown')).toBe(false);
  });

  it('typing in a terminal keeps a live session alive, but never revives an idle one', () => {
    const { service, created, setNow, repo } = setup();
    setNow(later(SESSION_IDLE_MS - 1));
    service.recordActivity(created.session.idHash);
    expect(repo.findByIdHash(created.session.idHash)?.lastSeenAt).toEqual(
      later(SESSION_IDLE_MS - 1),
    );
    setNow(later(2 * SESSION_IDLE_MS));
    service.recordActivity(created.session.idHash);
    expect(service.isActive(created.session.idHash)).toBe(false);
  });

  it('never outlives the helper ticket', () => {
    const { service } = setup();
    const { session } = service.create({
      username: 'bob',
      role: 'viewer',
      helperTicket: 't',
      remoteIp: '::1',
      userAgent: '',
      ticketExpiresAt: later(60_000),
    });
    expect(session.expiresAt).toEqual(later(60_000));
  });

  it('uses the __Host- cookie over HTTPS', () => {
    const { service } = setup();
    expect(service.cookieName).toBe('__Host-panel_session');
    expect(service.cookieOptions(T0)).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/',
    });
  });

  describe('the sessions list', () => {
    function more(service: SessionsService) {
      const other = service.create({
        username: 'alice',
        role: 'admin',
        helperTicket: 'ticket-2',
        remoteIp: '198.51.100.2',
        userAgent: 'phone',
        ticketExpiresAt: later(12 * 3_600_000),
      });
      const bob = service.create({
        username: 'bob',
        role: 'viewer',
        helperTicket: 'ticket-bob',
        remoteIp: '198.51.100.3',
        userAgent: 'laptop',
        ticketExpiresAt: later(12 * 3_600_000),
      });
      return { other, bob };
    }
    const asCaller = (s: {
      idHash: string;
      username: string;
      role: 'viewer' | 'admin';
      helperTicket: string;
      csrfToken: string;
      expiresAt: Date;
    }): RequestSession => ({ ...s });

    it("lists the caller's own sessions, everyone's only for an admin", () => {
      const { service, created } = setup();
      const { bob } = more(service);
      const alice = asCaller(created.session);
      const mine = service.list(alice, false);
      expect(mine.map((s) => s.user)).toEqual(['alice', 'alice']);
      expect(mine.filter((s) => s.current)).toHaveLength(1);
      expect(service.list(alice, true)).toHaveLength(3);
      // A viewer asking for everyone still gets only their own.
      expect(service.list(asCaller(bob.session), true)).toHaveLength(1);
      expect(mine[0]!.id).toMatch(/^[a-f0-9]{24}$/);
      expect(JSON.stringify(mine)).not.toContain('ticket');
    });

    it('revokes one session through the helper', async () => {
      const { service, helper, created, repo } = setup();
      const { bob } = more(service);
      helper.on('auth.revoke', () => ({ revoked: true }));
      await service.revoke(
        asCaller(created.session),
        publicSessionId(bob.session.idHash),
      );
      expect(helper.calls.at(-1)).toEqual({
        method: 'auth.revoke',
        params: { ticket: 'ticket-bob' },
        ticket: 'ticket-1',
      });
      expect(repo.findByIdHash(bob.session.idHash)).toBeUndefined();
    });

    it("doesn't let a viewer find another account's session", async () => {
      const { service, created } = setup();
      const { bob } = more(service);
      await expect(
        service.revoke(
          asCaller(bob.session),
          publicSessionId(created.session.idHash),
        ),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('logs out everywhere else, keeping this session', async () => {
      const { service, helper, created, repo } = setup();
      const { other, bob } = more(service);
      helper.on('auth.revoke', () => ({ revoked: true }));
      await expect(
        service.revokeOthers(asCaller(created.session)),
      ).resolves.toBe(1);
      expect(repo.findByIdHash(other.session.idHash)).toBeUndefined();
      expect(repo.findByIdHash(created.session.idHash)).toBeDefined();
      expect(repo.findByIdHash(bob.session.idHash)).toBeDefined();
    });
  });
});
