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

  it('opens the main config file unless a path is given', async () => {
    const helper = new FakeHelper().on('tools.configGet', () => ({
      user: 'alice',
      home: '/home/alice',
      path: '.vimrc',
      files: [],
      exists: false,
      content: '',
      sha256: 'missing',
      folder: '',
      extensions: [],
    }));
    const tools = new ToolsService(helper);
    await tools.config('t', 'vim', 'alice');
    await tools.config('t', 'neovim', 'alice', '.config/nvim/lua/a.lua');
    expect(helper.calls.map((c) => c.params)).toEqual([
      { tool: 'vim', user: 'alice' },
      { tool: 'neovim', user: 'alice', path: '.config/nvim/lua/a.lua' },
    ]);
  });

  it('saves a config file and reports an edit that went stale as a conflict', async () => {
    const helper = new FakeHelper().on('tools.configSet', () => {
      throw new HelperRpcError('conflict', '.vimrc changed since you opened it');
    });
    const save = new ToolsService(helper).saveConfig('t', {
      tool: 'vim',
      user: 'alice',
      path: '.vimrc',
      content: 'map <leader>w :w<CR>',
      baseSha256: 'missing',
    });
    await expect(save).rejects.toMatchObject({ status: 409 });
    expect(helper.calls[0]?.params).toMatchObject({ content: 'map <leader>w :w<CR>' });
  });
});
