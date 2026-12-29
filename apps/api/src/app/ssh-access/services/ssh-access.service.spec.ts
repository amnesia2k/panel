import { FakeHelper } from '../../auth/services/test-fakes';
import { SshLoginCheckQueryDto } from '../dtos/ssh-access.dto';
import { SshAccessService } from './ssh-access.service';

const FP = 'SHA256:noJ1jPogtAPYYqY9h6mFoSI0VbtqC0K53efLv5d9aKI';

describe('SshAccessService', () => {
  it('passes the reads to the helper, leaving out an empty since', async () => {
    const helper = new FakeHelper()
      .on('ssh.access', () => ({ installed: true, serverDefault: true, ports: [22], hostKeys: [], dependsOnAddress: false, accounts: [] }))
      .on('ssh.keys', () => ({ user: 'alice', path: '/home/alice/.ssh/authorized_keys', keys: [] }))
      .on('ssh.keyLoginCheck', () => ({ found: false }));
    const service = new SshAccessService(helper);

    await service.access('t');
    await service.keys('t', 'alice');
    await service.loginCheck('t', Object.assign(new SshLoginCheckQueryDto(), { user: 'alice', fingerprint: FP }));
    await service.loginCheck('t', Object.assign(new SshLoginCheckQueryDto(), { user: 'alice', fingerprint: FP, since: '2026-03-01T14:00:00Z' }));

    expect(helper.calls.map((c) => [c.method, c.params])).toEqual([
      ['ssh.access', {}],
      ['ssh.keys', { user: 'alice' }],
      ['ssh.keyLoginCheck', { user: 'alice', fingerprint: FP }],
      ['ssh.keyLoginCheck', { user: 'alice', fingerprint: FP, since: '2026-03-01T14:00:00Z' }],
    ]);
  });
});
