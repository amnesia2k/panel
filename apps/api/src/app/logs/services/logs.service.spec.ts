import { FakeHelper } from '../../auth/services/test-fakes';
import { JournalQueryDto } from '../dtos/logs.dto';
import { LogsService } from './logs.service';

describe('LogsService', () => {
  it('passes only the filters that were set', async () => {
    const helper = new FakeHelper()
      .on('logs.journal', () => ({ entries: [] }))
      .on('logs.file', () => ({ path: '/var/log/syslog', size: 0, text: '' }))
      .on('logs.files', () => ({ files: [] }))
      .on('system.schedules', () => ({ timers: [], cron: [] }));
    const service = new LogsService(helper);

    const plain = Object.assign(new JournalQueryDto(), { lines: 100 });
    const filtered = Object.assign(new JournalQueryDto(), {
      lines: 50,
      unit: 'nginx',
      priority: 3,
      since: '1h',
      after: 'c1',
    });
    await service.journal('t', plain);
    await service.journal('t', filtered);
    await service.file('t', '/var/log/syslog', 200);
    await service.files('t');
    await service.schedules('t');

    expect(helper.calls.map((c) => [c.method, c.params])).toEqual([
      ['logs.journal', { lines: 100 }],
      ['logs.journal', { lines: 50, unit: 'nginx', priority: 3, since: '1h', after: 'c1' }],
      ['logs.file', { path: '/var/log/syslog', lines: 200 }],
      ['logs.files', {}],
      ['system.schedules', {}],
    ]);
  });
});
