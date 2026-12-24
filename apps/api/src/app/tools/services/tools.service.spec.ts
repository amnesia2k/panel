import { HttpException } from '@nestjs/common';
import { HelperRpcError } from '../../../common/helper/helper-rpc.errors';
import { FakeHelper } from '../../auth/services/test-fakes';
import { ToolsService } from './tools.service';

describe('ToolsService', () => {
  it('asks the helper for the tools', async () => {
    const helper = new FakeHelper().on('tools.list', () => ({ tools: [] }));
    await expect(new ToolsService(helper).list('t')).resolves.toEqual({ tools: [] });
    expect(helper.calls.map((c) => c.method)).toEqual(['tools.list']);
  });

  it('turns a helper error into an HTTP error', async () => {
    const helper = new FakeHelper().on('tools.list', () => {
      throw new HelperRpcError('internal', 'dpkg-query failed');
    });
    await expect(new ToolsService(helper).list('t')).rejects.toBeInstanceOf(HttpException);
  });
});
