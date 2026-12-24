import { HttpException } from '@nestjs/common';
import type { PanelConfig } from '../../../config/panel-config.validation';
import { FakeHelper } from '../../auth/services/test-fakes';
import type {
  PanelRelease,
  ReleaseSource,
} from '../providers/release-source.interface';
import { UpdateCheckService } from './update-check.service';
import { UpdatesService } from './updates.service';

const release: PanelRelease = {
  version: '0.3.0',
  notes: 'Faster.',
  url: 'https://github.com/x/y/releases/tag/v0.3.0',
  publishedAt: '2026-12-20T10:00:00Z',
};

function checks(source: ReleaseSource): UpdateCheckService {
  const config = { updates: { check: true } } as PanelConfig;
  const service = new UpdateCheckService(source, config);
  service.current = '0.2.0';
  return service;
}

describe('UpdateCheckService', () => {
  it('reports a newer release as available', async () => {
    const overview = await checks({
      latest: () => Promise.resolve(release),
    }).check();
    expect(overview).toMatchObject({
      current: '0.2.0',
      available: true,
      error: null,
    });
    expect(overview.latest?.version).toBe('0.3.0');
    expect(overview.checkedAt).not.toBeNull();
  });

  it('shows a failed check as a failure, never as up to date', async () => {
    const overview = await checks({
      latest: () => Promise.reject(new Error('GitHub answered 503')),
    }).check();
    expect(overview.available).toBe(false);
    expect(overview.error).toContain('503');
  });
});

describe('UpdatesService', () => {
  it('starts only the release the check found', async () => {
    const helper = new FakeHelper().on('panel.update', () => ({ id: 'u1' }));
    const updateChecks = checks({ latest: () => Promise.resolve(release) });
    const service = new UpdatesService(helper, updateChecks);

    await expect(service.apply('t', '0.3.0')).rejects.toBeInstanceOf(
      HttpException,
    );
    await updateChecks.check();
    await expect(service.apply('t', '9.9.9')).rejects.toBeInstanceOf(
      HttpException,
    );
    await expect(service.apply('t', '0.3.0')).resolves.toEqual({ id: 'u1' });
    expect(helper.calls).toEqual([
      { method: 'panel.update', params: { version: '0.3.0' }, ticket: 't' },
    ]);
  });
});
