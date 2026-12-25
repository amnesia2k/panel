import type { RequestSession } from '../../../common/auth/request-session';
import { LiveAllowlist } from '../../../config/ip-allowlist';
import { FakeHelper } from '../../auth/services/test-fakes';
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
  return { helper, live, access: new AccessService(helper, live) };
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
});
