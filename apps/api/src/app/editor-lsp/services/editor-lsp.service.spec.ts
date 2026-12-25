import { HttpException } from '@nestjs/common';
import { HelperRpcError } from '../../../common/helper/helper-rpc.errors';
import type { HelperRpc } from '../../../common/helper/helper-rpc.interface';
import type { PanelConfig } from '../../../config/panel-config.validation';
import { EditorLspService } from './editor-lsp.service';

function fakeHelper(answer: unknown = { ok: true }) {
  return {
    call: jest.fn().mockResolvedValue(answer),
    close: jest.fn(),
  };
}

function setup(timeoutMs = 30_000) {
  const shared = fakeHelper({ running: true, id: 'a'.repeat(32) });
  const opened: ReturnType<typeof fakeHelper>[] = [];
  const connect = () => {
    const conn = fakeHelper({ accepted: 1 });
    opened.push(conn);
    return conn as unknown as HelperRpc;
  };
  const config = { helper: { socket: '/run/panel/helper.sock', timeout_ms: timeoutMs } } as PanelConfig;
  const service = new EditorLspService(shared, connect, config);
  return { service, shared, opened };
}

describe('EditorLspService', () => {
  it('starts through the shared connection with the session ticket', async () => {
    const { service, shared } = setup();
    await service.start('ticket', '/var/www/shop', 'typescript');
    expect(shared.call).toHaveBeenCalledWith('lsp.start', { dir: '/var/www/shop', server: 'typescript' }, 'ticket');
  });

  it("sends each server's messages on its own connection, reused across sends", async () => {
    const { service, shared, opened } = setup();
    await service.send('t', 'id1', ['{"jsonrpc":"2.0","method":"initialized"}']);
    await service.send('t', 'id1', ['{}']);
    await service.send('t', 'id2', ['{}']);
    expect(opened).toHaveLength(2);
    expect(opened[0]!.call).toHaveBeenCalledTimes(2);
    expect(opened[0]!.call).toHaveBeenCalledWith('lsp.send', { id: 'id1', messages: ['{}'] }, 't');
    expect(shared.call).not.toHaveBeenCalled();
  });

  it("closes a server's connection when it is stopped", async () => {
    const { service, shared, opened } = setup();
    await service.send('t', 'id1', ['{}']);
    await service.stop('t', 'id1');
    expect(opened[0]!.close).toHaveBeenCalled();
    expect(shared.call).toHaveBeenCalledWith('lsp.stop', { id: 'id1' }, 't');
  });

  it('turns helper errors into HTTP errors', async () => {
    const { service, shared } = setup();
    shared.call.mockRejectedValueOnce(new HelperRpcError('forbidden', 'not an app folder'));
    await expect(service.start('t', '/etc', 'eslint')).rejects.toBeInstanceOf(HttpException);
  });

  it('polls for less than the helper connection waits', () => {
    expect(setup(30_000).service.pollMs()).toBe(15_000);
    expect(setup(10_000).service.pollMs()).toBe(5_000);
    expect(setup(1_000).service.pollMs()).toBe(0);
  });
});
