import type { SitesListResult } from '@panel/protocol';
import type { HelperRpc } from '../../../common/helper/helper-rpc.interface';
import { SitesService } from './sites.service';

describe('SitesService', () => {
  it('asks the helper with the caller ticket', async () => {
    const result: SitesListResult = { nginx: 'sites-enabled', sites: [] };
    const call = jest.fn().mockResolvedValue(result);
    const service = new SitesService({ call } as unknown as HelperRpc);
    await expect(service.list('ticket-a')).resolves.toEqual(result);
    expect(call).toHaveBeenCalledWith('sites.list', {}, 'ticket-a');
  });
});
