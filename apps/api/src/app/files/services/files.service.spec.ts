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
});
