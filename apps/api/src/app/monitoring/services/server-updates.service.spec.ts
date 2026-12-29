import type { SystemUpdatesResult } from '@panel/protocol';
import type { HelperRpc } from '../../../common/helper/helper-rpc.interface';
import { SERVER_UPDATES_CACHE_MS } from '../monitoring.constants';
import { ServerUpdatesService } from './server-updates.service';

const result: SystemUpdatesResult = {
  packages: ['openssl', 'htop'],
  security: ['openssl'],
  listsAgeSeconds: 3600,
};

describe('ServerUpdatesService', () => {
  it('asks the helper with the caller ticket, then serves from cache', async () => {
    const call = jest.fn().mockResolvedValue(result);
    const service = new ServerUpdatesService({ call } as unknown as HelperRpc);
    await expect(service.pending('ticket-a', 1000)).resolves.toEqual(result);
    await service.pending('ticket-b', 1000 + SERVER_UPDATES_CACHE_MS - 1);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith('system.updates', {}, 'ticket-a');
    await service.pending('ticket-b', 1000 + SERVER_UPDATES_CACHE_MS);
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('caches nothing when the helper fails', async () => {
    const call = jest
      .fn()
      .mockRejectedValueOnce(new Error('helper down'))
      .mockResolvedValue(result);
    const service = new ServerUpdatesService({ call } as unknown as HelperRpc);
    await expect(service.pending('t', 1000)).rejects.toBeDefined();
    await expect(service.pending('t', 1001)).resolves.toEqual(result);
  });
});
