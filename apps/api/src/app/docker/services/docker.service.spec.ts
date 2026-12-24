import { HttpException } from '@nestjs/common';
import { FakeHelper } from '../../auth/services/test-fakes';
import { DockerService } from './docker.service';

describe('DockerService', () => {
  it('passes each call and the ticket to the helper', async () => {
    const helper = new FakeHelper()
      .on('docker.overview', () => ({
        available: true,
        containers: [],
        images: [],
        volumes: [],
        networks: [],
      }))
      .on('docker.stats', () => ({ stats: [] }))
      .on('docker.logs', () => ({ text: 'ok' }))
      .on('docker.control', () => ({}))
      .on('docker.imageRemove', () => ({}));
    const service = new DockerService(helper);

    await service.overview('t');
    await service.stats('t');
    await service.logs('t', 'api', 300);
    await expect(service.control('t', 'api', 'restart')).resolves.toBeNull();
    await expect(service.removeImage('t', 'sha256:abcdef012345')).resolves.toBeNull();

    expect(helper.calls.map((c) => [c.method, c.params])).toEqual([
      ['docker.overview', {}],
      ['docker.stats', {}],
      ['docker.logs', { id: 'api', lines: 300 }],
      ['docker.control', { id: 'api', action: 'restart' }],
      ['docker.imageRemove', { id: 'sha256:abcdef012345' }],
    ]);
  });

  it('turns a helper refusal into an HTTP error', async () => {
    const helper = new FakeHelper().fail(
      'docker.control',
      'reauth_required',
      'Confirm your password',
    );
    await expect(
      new DockerService(helper).control('t', 'api', 'remove'),
    ).rejects.toBeInstanceOf(HttpException);
  });
});
