import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import { FakeHelper } from '../../auth/services/test-fakes';
import type { SavedConnection } from '../domain/connection';
import type { DatabaseConnectionsService } from './database-connections.service';
import { DatabaseDumpsService, dumpEngine } from './database-dumps.service';

const admin: RequestSession = {
  idHash: 'h',
  username: 'ada',
  role: 'admin',
  helperTicket: 't-ada',
  csrfToken: 'c',
  expiresAt: new Date(Date.now() + 60_000),
};

function connection(over: Partial<SavedConnection> = {}): SavedConnection {
  return {
    id: 'conn-0001',
    serverId: 'local',
    name: 'Shop',
    engine: 'postgresql',
    host: '127.0.0.1',
    port: 5432,
    socket: '',
    database: 'shop',
    username: 'panel_ro',
    tlsMode: 'disable',
    caCert: '',
    readOnly: true,
    allowPrivate: false,
    sqlitePath: '',
    authSource: '',
    statementTimeoutMs: 30_000,
    secretCiphertext: '',
    createdBy: 'ada',
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

async function readStream(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(part as Buffer);
  return Buffer.concat(parts);
}

describe('DatabaseDumpsService', () => {
  it('dumps only databases on this server', () => {
    expect(dumpEngine(connection())).toBe('postgresql');
    expect(
      dumpEngine(
        connection({
          engine: 'mariadb',
          host: '',
          socket: '/run/mysqld/mysqld.sock',
        }),
      ),
    ).toBe('mariadb');
    expect(
      dumpEngine(
        connection({ engine: 'sqlite', host: '', sqlitePath: '/srv/a.db' }),
      ),
    ).toBe('sqlite');
    expect(dumpEngine(connection({ host: 'db.example.com' }))).toBeNull();
    expect(dumpEngine(connection({ engine: 'valkey', port: 6379 }))).toBe(
      'valkey',
    );
    // A cache holds nothing worth a dump.
    expect(dumpEngine(connection({ engine: 'memcached' }))).toBeNull();
  });

  it('dumps a Redis snapshot whole, without naming a database', async () => {
    const shared = new FakeHelper().on('databases.dumpStart', () => ({
      dumpId: 'c'.repeat(32),
      filename: 'redis-2026.rdb.gz',
    }));
    const service = new DatabaseDumpsService(shared, () => new FakeHelper(), {
      find: () => connection({ engine: 'redis', port: 6379, database: '3' }),
    } as unknown as DatabaseConnectionsService);
    await service.start(admin, 'conn-0001', '5');
    expect(shared.calls[0]?.params).toEqual({ engine: 'redis' });
  });

  it('starts a dump and streams it once, on its own helper connection', async () => {
    const parts = [
      { data: '', done: false, size: 0, error: '' },
      {
        data: Buffer.from('gzip-').toString('base64'),
        done: false,
        size: 5,
        error: '',
      },
      {
        data: Buffer.from('bytes').toString('base64'),
        done: false,
        size: 10,
        error: '',
      },
      { data: '', done: true, size: 10, error: '' },
    ];
    const shared = new FakeHelper().on('databases.dumpStart', () => ({
      dumpId: 'a'.repeat(32),
      filename: 'shop-2026.sql.gz',
    }));
    const own = new FakeHelper().on('databases.dumpRead', () => parts.shift()!);
    let closed = false;
    own.close = () => {
      closed = true;
    };
    const service = new DatabaseDumpsService(shared, () => own, {
      find: () => connection(),
    } as unknown as DatabaseConnectionsService);

    const started = await service.start(admin, 'conn-0001', undefined);
    expect(shared.calls[0]).toMatchObject({
      method: 'databases.dumpStart',
      params: { engine: 'postgresql', database: 'shop' },
      ticket: 't-ada',
    });
    const file = service.download(admin, started.dumpId);
    const body = await readStream(file.getStream());
    expect(body.toString()).toBe('gzip-bytes');
    expect(
      own.calls.map((call) => (call.params as { offset: number }).offset),
    ).toEqual([0, 0, 5, 10]);
    expect(
      own.calls.some((call) => call.method === 'databases.dumpDelete'),
    ).toBe(false);
    expect(closed).toBe(true);
    expect(() => service.download(admin, started.dumpId)).toThrow(
      NotFoundException,
    );
  });

  it("drops a dump whose download fails, and refuses another admin's", async () => {
    const shared = new FakeHelper().on('databases.dumpStart', () => ({
      dumpId: 'b'.repeat(32),
      filename: 'x.sql.gz',
    }));
    const own = new FakeHelper()
      .on('databases.dumpRead', () => ({
        data: '',
        done: false,
        size: 0,
        error: 'pg_dump: permission denied',
      }))
      .on('databases.dumpDelete', () => ({}));
    own.close = () => undefined;
    const service = new DatabaseDumpsService(shared, () => own, {
      find: () => connection(),
    } as unknown as DatabaseConnectionsService);
    const started = await service.start(admin, 'conn-0001', 'other');
    expect(shared.calls[0]?.params).toMatchObject({ database: 'other' });
    expect(() =>
      service.download({ ...admin, username: 'bob' }, started.dumpId),
    ).toThrow(NotFoundException);
    const file = service.download(admin, started.dumpId);
    await expect(readStream(file.getStream())).rejects.toThrow(
      /permission denied/,
    );
    expect(
      own.calls.some((call) => call.method === 'databases.dumpDelete'),
    ).toBe(true);
  });

  it('refuses remote databases', async () => {
    const service = new DatabaseDumpsService(
      new FakeHelper(),
      () => new FakeHelper(),
      {
        find: () => connection({ host: 'db.example.com' }),
      } as unknown as DatabaseConnectionsService,
    );
    await expect(service.start(admin, 'conn-0001', undefined)).rejects.toThrow(
      BadRequestException,
    );
  });
});
