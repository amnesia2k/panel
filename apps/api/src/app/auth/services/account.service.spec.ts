import type { RequestSession } from '../../../common/auth/request-session';
import { AccountService } from './account.service';
import { SessionsService } from './sessions.service';
import { FakeHelper, memoryRepository, TEST_CONFIG } from './test-fakes';

const EXPIRES = new Date(Date.now() + 3_600_000);

function setup() {
  const repo = memoryRepository();
  const helper = new FakeHelper();
  const sessions = new SessionsService(repo, helper, TEST_CONFIG);
  const make = (username: string, ticket: string) =>
    sessions.create({
      username,
      role: username === 'alice' ? 'admin' : 'viewer',
      helperTicket: ticket,
      remoteIp: '203.0.113.7',
      userAgent: 'test',
      ticketExpiresAt: EXPIRES,
    }).session;
  const me = make('alice', 't-me');
  const myOther = make('alice', 't-other');
  const bob = make('bob', 't-bob');
  const caller: RequestSession = { ...me };
  return {
    repo,
    helper,
    account: new AccountService(helper, sessions),
    caller,
    myOther,
    bob,
  };
}

describe('AccountService', () => {
  it('changes the password and drops my other sessions, not this one', async () => {
    const { helper, account, caller, repo, myOther, bob } = setup();
    helper.on('account.passwordChange', () => ({ changed: true, loggedOut: 1 }));
    await expect(
      account.changePassword(caller, 'old-pass', 'a-new-long-pass'),
    ).resolves.toEqual({ changed: true, loggedOut: 1 });
    expect(helper.calls[0]).toEqual({
      method: 'account.passwordChange',
      params: { currentPassword: 'old-pass', newPassword: 'a-new-long-pass' },
      ticket: 't-me',
    });
    expect(repo.findByIdHash(caller.idHash)).toBeDefined();
    expect(repo.findByIdHash(myOther.idHash)).toBeUndefined();
    expect(repo.findByIdHash(bob.idHash)).toBeDefined();
  });

  it('keeps every session when the helper refuses the change', async () => {
    const { helper, account, caller, repo, myOther } = setup();
    helper.fail('account.passwordChange', 'bad_request', 'The current password is wrong.');
    await expect(
      account.changePassword(caller, 'wrong', 'a-new-long-pass'),
    ).rejects.toMatchObject({ status: 400 });
    expect(repo.findByIdHash(myOther.idHash)).toBeDefined();
  });

  it("an admin setting someone's password logs them out everywhere", async () => {
    const { helper, account, caller, repo, bob } = setup();
    helper.on('account.passwordSet', () => ({ changed: true, loggedOut: 1 }));
    await account.setPassword(caller, 'bob', 'long-enough-pass');
    expect(repo.findByIdHash(bob.idHash)).toBeUndefined();
  });

  it('a two-step reset logs the account out; nothing happens when it was off', async () => {
    const { helper, account, caller, repo, bob } = setup();
    helper.on('totp.reset', () => ({ disabled: false }));
    await account.resetTotp(caller, 'bob');
    expect(repo.findByIdHash(bob.idHash)).toBeDefined();
    helper.on('totp.reset', () => ({ disabled: true }));
    await account.resetTotp(caller, 'bob');
    expect(repo.findByIdHash(bob.idHash)).toBeUndefined();
  });

  it('passes a wrong first code back as a 400', async () => {
    const { helper, account, caller } = setup();
    helper.fail('totp.enrollConfirm', 'bad_request', "That code didn't match.");
    await expect(account.confirmTotp(caller, '123456')).rejects.toMatchObject({
      status: 400,
    });
  });
});
