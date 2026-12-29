import type { RequestSession } from '../../../common/auth/request-session';
import { LiveAllowlist } from '../../../config/ip-allowlist';
import { LiveRootLogin } from '../../../config/live-root-login';
import { SessionsService } from '../../auth/services/sessions.service';
import {
  FakeHelper,
  memoryRepository,
  TEST_CONFIG,
} from '../../auth/services/test-fakes';
import { AccessService } from './access.service';

const caller = {
  idHash: 'h',
  username: 'alice',
  role: 'admin',
  helperTicket: 't',
  csrfToken: 'c',
  expiresAt: new Date(),
} satisfies RequestSession;

function setup(entries: string[] = []) {
  const helper = new FakeHelper().on('access.allowlistSet', (p) => ({
    entries: p.entries,
  }));
  const live = new LiveAllowlist(entries);
  const root = new LiveRootLogin(true);
  const sessions = new SessionsService(memoryRepository(), helper, TEST_CONFIG);
  return {
    helper,
    live,
    root,
    sessions,
    access: new AccessService(helper, live, root, sessions),
  };
}

function rootSession(sessions: SessionsService) {
  return sessions.create({
    username: 'root',
    role: 'admin',
    helperTicket: 'root-ticket',
    remoteIp: '203.0.113.9',
    userAgent: 'test',
    ticketExpiresAt: new Date(Date.now() + 3_600_000),
  });
}

describe('AccessService', () => {
  it('saves through the helper, then swaps the live list', async () => {
    const { helper, live, access } = setup();
    await expect(
      access.setAllowlist(caller, [' 203.0.113.0/24 ', ''], '203.0.113.9'),
    ).resolves.toEqual({ entries: ['203.0.113.0/24'], yourIp: '203.0.113.9' });
    expect(helper.calls[0]?.params).toEqual({
      entries: ['203.0.113.0/24'],
      remoteIp: '203.0.113.9',
    });
    expect(live.allows('198.51.100.1')).toBe(false);
  });

  it('refuses a list that would lock the caller out', async () => {
    const { helper, live, access } = setup();
    await expect(
      access.setAllowlist(caller, ['10.0.0.0/8'], '203.0.113.9'),
    ).rejects.toMatchObject({ status: 400 });
    expect(helper.calls).toHaveLength(0);
    expect(live.entries).toEqual([]);
  });

  it('refuses something that is not an address', async () => {
    const { access } = setup();
    await expect(
      access.setAllowlist(caller, ['example.com'], '203.0.113.9'),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('keeps the old list when the helper fails', async () => {
    const { helper, live, access } = setup(['203.0.113.9']);
    helper.fail('access.allowlistSet', 'reauth_required');
    await expect(
      access.setAllowlist(caller, ['203.0.113.0/24'], '203.0.113.9'),
    ).rejects.toMatchObject({ status: 403 });
    expect(live.entries).toEqual(['203.0.113.9']);
  });

  it('passes only the filters that were given to the audit log', async () => {
    const { helper, access } = setup();
    helper.on('audit.list', () => ({ events: [], total: 0, truncated: false }));
    await access.audit(caller, { limit: 50, offset: 0, action: 'login', ok: false });
    expect(helper.calls[0]?.params).toEqual({
      limit: 50,
      offset: 0,
      action: 'login',
      ok: false,
    });
  });

  it('shows the root policy in force and how many sessions root has', () => {
    const { sessions, access } = setup();
    rootSession(sessions);
    expect(access.rootLogin()).toEqual({ allowRoot: true, rootSessions: 1 });
  });

  it("turning root login off swaps it live and ends root's sessions", async () => {
    const { helper, root, sessions, access } = setup();
    rootSession(sessions);
    helper.on('access.rootLogin', (p) => ({
      allowRoot: p.allow,
      endedSessions: 1,
    }));
    await expect(access.setRootLogin(caller, false)).resolves.toEqual({
      allowRoot: false,
      endedSessions: 1,
    });
    expect(helper.calls[0]?.params).toEqual({ allow: false });
    expect(root.allowed).toBe(false);
    expect(access.rootLogin().rootSessions).toBe(0);
  });

  it('keeps the old policy when the helper refuses', async () => {
    const { helper, root, sessions, access } = setup();
    rootSession(sessions);
    helper.fail('access.rootLogin', 'conflict', 'No other admin.');
    await expect(access.setRootLogin(caller, false)).rejects.toMatchObject({
      status: 409,
    });
    expect(root.allowed).toBe(true);
    expect(access.rootLogin().rootSessions).toBe(1);
  });
});
