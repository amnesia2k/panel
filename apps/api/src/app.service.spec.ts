import { AppService } from './app.service';
import { HelperRpcError } from './common/helper/helper-rpc.errors';
import type { HelperRpc } from './common/helper/helper-rpc.interface';

function fakeHelper(call: HelperRpc['call']): HelperRpc {
  return { call, close: () => undefined };
}

describe('AppService.getHealth', () => {
  it('is ok when the helper answers the ping', async () => {
    const service = new AppService(
      fakeHelper(() =>
        Promise.resolve({ version: '0.1.0', uptimeSeconds: 42 }),
      ),
    );

    await expect(service.getHealth()).resolves.toMatchObject({
      status: 'ok',
      helper: { reachable: true, version: '0.1.0', uptimeSeconds: 42 },
    });
  });

  it('is degraded, not failing, when the helper is down', async () => {
    const service = new AppService(
      fakeHelper(() =>
        Promise.reject(
          new HelperRpcError('unreachable', 'Helper socket error'),
        ),
      ),
    );

    await expect(service.getHealth()).resolves.toMatchObject({
      status: 'degraded',
      helper: { reachable: false, error: 'Helper socket error' },
    });
  });
});
