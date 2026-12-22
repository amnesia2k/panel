import type { SecuritySshResult } from '@panel/protocol';
import type { HelperRpc } from '../../../common/helper/helper-rpc.interface';
import { SSH_SECURITY_CACHE_MS } from '../monitoring.constants';
import { SshSecurityService } from './ssh-security.service';

const result: SecuritySshResult = {
  windowHours: 24,
  failedLogins: 3,
  topSources: [{ address: '203.0.113.9', count: 3 }],
  passwordLogin: true,
  fail2ban: 'running',
  banned: ['203.0.113.9'],
  bannedTotal: 1,
};

describe('SshSecurityService', () => {
  it('asks the helper with the caller ticket, then serves from cache', async () => {
    const call = jest.fn().mockResolvedValue(result);
    const service = new SshSecurityService({ call } as unknown as HelperRpc);
    await expect(service.ssh('ticket-a', 1000)).resolves.toEqual(result);
    await service.ssh('ticket-b', 1000 + SSH_SECURITY_CACHE_MS - 1);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith('security.ssh', {}, 'ticket-a');
    await service.ssh('ticket-b', 1000 + SSH_SECURITY_CACHE_MS);
    expect(call).toHaveBeenCalledTimes(2);
  });
});
