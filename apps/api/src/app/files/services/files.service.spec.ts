import { HttpException } from '@nestjs/common';
import { FakeHelper } from '../../auth/services/test-fakes';
import { FilesService } from './files.service';

describe('FilesService', () => {
  it('passes the folder, the path and the ticket to the helper', async () => {
    const helper = new FakeHelper()
      .on('files.list', () => ({
        dir: '/var/www/api',
        path: '',
        owner: 'ola',
        entries: [],
        truncated: false,
      }))
      .on('files.read', () => ({
        path: 'src/main.ts',
        folder: false,
        size: 3,
        binary: false,
        truncated: false,
        content: 'x=1',
      }));
    const service = new FilesService(helper);

    await service.list('admin-ticket', '/var/www/api', '');
    await service.read('admin-ticket', '/var/www/api', 'src/main.ts');

    expect(helper.calls).toEqual([
      {
        method: 'files.list',
        params: { dir: '/var/www/api', path: '' },
        ticket: 'admin-ticket',
      },
      {
        method: 'files.read',
        params: { dir: '/var/www/api', path: 'src/main.ts' },
        ticket: 'admin-ticket',
      },
    ]);
  });

  it('turns a helper refusal into an HTTP error', async () => {
    const helper = new FakeHelper().fail(
      'files.list',
      'forbidden',
      'not an app folder',
    );
    const service = new FilesService(helper);
    await expect(service.list('t', '/etc', '')).rejects.toBeInstanceOf(
      HttpException,
    );
  });

  it('sends a save with its base version, and the editor calls with their params', async () => {
    const helper = new FakeHelper()
      .on('files.write', () => ({ sha256: 'b'.repeat(64) }))
      .on('files.create', () => ({ path: 'src/new.ts' }))
      .on('files.rename', () => ({ path: 'src/b.ts' }))
      .on('files.delete', () => ({ deleted: true }))
      .on('files.git', () => ({
        repo: true,
        branch: 'main',
        changes: [],
        truncated: false,
      }))
      .on('files.gitHead', () => ({ exists: true, content: 'x' }));
    const service = new FilesService(helper);
    const dir = '/var/www/api';

    await service.write('t', {
      dir,
      path: 'src/a.ts',
      content: '<App />',
      baseSha256: 'a'.repeat(64),
    });
    await service.create('t', dir, 'src/new.ts', 'file');
    await service.rename('t', dir, 'src/a.ts', 'src/b.ts');
    await service.delete('t', dir, 'src/b.ts');
    await service.git('t', dir);
    await service.gitHead('t', dir, 'src/b.ts');

    expect(helper.calls.map((c) => [c.method, c.params])).toEqual([
      [
        'files.write',
        {
          dir,
          path: 'src/a.ts',
          content: '<App />',
          baseSha256: 'a'.repeat(64),
        },
      ],
      ['files.create', { dir, path: 'src/new.ts', kind: 'file' }],
      ['files.rename', { dir, from: 'src/a.ts', to: 'src/b.ts' }],
      ['files.delete', { dir, path: 'src/b.ts' }],
      ['files.git', { dir }],
      ['files.gitHead', { dir, path: 'src/b.ts' }],
    ]);
  });

  it('passes a stale save on as a conflict', async () => {
    const helper = new FakeHelper().fail('files.write', 'conflict', 'changed');
    const service = new FilesService(helper);
    await expect(
      service.write('t', {
        dir: '/var/www/api',
        path: 'a',
        content: '',
        baseSha256: 'missing',
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
});
