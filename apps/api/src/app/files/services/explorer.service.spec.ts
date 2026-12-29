import { NotFoundException } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import { FakeHelper } from '../../auth/services/test-fakes';
import {
  attachmentName,
  ExplorerDownloadsService,
} from './explorer-downloads.service';
import { ExplorerService } from './explorer.service';

const session = {
  username: 'alice',
  helperTicket: 'ticket',
} as RequestSession;

describe('ExplorerService', () => {
  it('passes the call and the ticket straight to the helper', async () => {
    const helper = new FakeHelper().on('files.ls', () => ({
      path: '/etc',
      realPath: '/etc',
      as: 'alice',
      entries: [],
      total: 0,
      offset: 0,
      truncated: false,
      note: '',
    }));
    const explorer = new ExplorerService(helper);
    await explorer.call(
      'files.ls',
      { path: '/etc', mode: 'self', offset: 0, limit: 10 },
      'ticket',
    );
    expect(helper.calls).toEqual([
      {
        method: 'files.ls',
        params: { path: '/etc', mode: 'self', offset: 0, limit: 10 },
        ticket: 'ticket',
      },
    ]);
  });

  it('turns the helper asking for the password into 1006', async () => {
    const helper = new FakeHelper().fail('files.cat', 'reauth_required');
    const explorer = new ExplorerService(helper);
    await expect(
      explorer.call('files.cat', { path: '/etc/shadow', mode: 'self' }, 't'),
    ).rejects.toMatchObject({ response: { code: 1006 } });
  });
});

describe('ExplorerDownloadsService', () => {
  function setup() {
    const control = new FakeHelper().on('files.downloadStart', () => ({
      downloadId: 'a'.repeat(32),
      name: 'site.tar.gz',
      size: 0,
    }));
    let reads = 0;
    const stream = new FakeHelper()
      .on('files.downloadRead', ({ offset }) => {
        reads++;
        return offset === 0
          ? { data: Buffer.from('hello').toString('base64'), done: false, error: '' }
          : { data: '', done: true, error: '' };
      })
      .on('files.downloadEnd', () => ({ cancelled: true }));
    const service = new ExplorerDownloadsService(
      new ExplorerService(control),
      () => stream,
    );
    return { service, stream, reads: () => reads };
  }

  it('streams the parts, then ends the download in the helper', async () => {
    const { service, stream } = setup();
    const started = await service.start(session, {
      path: '/var/www/site',
      mode: 'self',
      format: 'tar.gz',
    });
    const file = service.download(session, started.downloadId);
    const chunks: Buffer[] = [];
    for await (const chunk of file.getStream()) {
      chunks.push(chunk as Buffer);
    }
    expect(Buffer.concat(chunks).toString()).toBe('hello');
    expect(stream.calls.map((c) => c.method)).toEqual([
      'files.downloadRead',
      'files.downloadRead',
      'files.downloadEnd',
    ]);
  });

  it('is fetched once, by the account that started it', async () => {
    const { service } = setup();
    const started = await service.start(session, {
      path: '/x',
      mode: 'self',
      format: 'tar.gz',
    });
    expect(() =>
      service.download({ ...session, username: 'bob' }, started.downloadId),
    ).toThrow(NotFoundException);
    service.download(session, started.downloadId);
    expect(() => service.download(session, started.downloadId)).toThrow(
      NotFoundException,
    );
  });

  it('names the attachment safely', () => {
    expect(attachmentName('a "b".txt')).toBe(
      `attachment; filename="a__b_.txt"; filename*=UTF-8''a%20%22b%22.txt`,
    );
  });
});
