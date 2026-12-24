import { HttpException } from '@nestjs/common';
import { FakeHelper } from '../../auth/services/test-fakes';
import { ServicesService } from './services.service';

const unit = {
  name: 'nginx.service',
  description: 'web',
  load: 'loaded',
  active: 'active',
  sub: 'running',
  enabled: 'enabled',
  guard: 'none' as const,
};

describe('ServicesService', () => {
  it('passes the unit, the action, the typed name and the ticket to the helper', async () => {
    const helper = new FakeHelper()
      .on('services.list', () => ({ units: [unit] }))
      .on('services.get', () => ({ unit, journal: '' }))
      .on('services.control', () => ({ unit }));
    const service = new ServicesService(helper);

    await service.list('t');
    await service.get('t', 'nginx.service');
    await service.get('t', 'nginx.service', 300);
    await service.control('t', 'nginx.service', 'restart');
    await service.control('t', 'ssh.service', 'stop', 'ssh');

    expect(helper.calls.map((c) => [c.method, c.params])).toEqual([
      ['services.list', {}],
      ['services.get', { name: 'nginx.service' }],
      ['services.get', { name: 'nginx.service', lines: 300 }],
      ['services.control', { name: 'nginx.service', action: 'restart' }],
      ['services.control', { name: 'ssh.service', action: 'stop', confirm: 'ssh' }],
    ]);
    expect(helper.calls.every((c) => c.ticket === 't')).toBe(true);
  });

  it('turns a helper refusal into an HTTP error', async () => {
    const helper = new FakeHelper().fail(
      'services.control',
      'forbidden',
      'runs the panel itself',
    );
    const service = new ServicesService(helper);
    await expect(
      service.control('t', 'panel-api.service', 'stop'),
    ).rejects.toBeInstanceOf(HttpException);
  });
});
