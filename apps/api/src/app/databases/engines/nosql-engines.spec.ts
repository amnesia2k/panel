import { createServer, type Server } from 'node:net';
import type { ConnectionTarget } from './database-engine';

/** A stand-in for ioredis: answers COMMAND INFO from a table and records what was sent. */
const sent: unknown[][] = [];
const commandTable: Record<string, unknown[] | null> = {
  get: [
    Buffer.from('get'),
    2,
    [Buffer.from('readonly')],
    1,
    1,
    1,
    [Buffer.from('@read')],
  ],
  set: [
    Buffer.from('set'),
    -3,
    [Buffer.from('write')],
    1,
    1,
    1,
    [Buffer.from('@write')],
  ],
  flushall: [
    Buffer.from('flushall'),
    -1,
    [Buffer.from('write')],
    0,
    0,
    0,
    [Buffer.from('@dangerous')],
  ],
};

class FakeRedis {
  status = 'wait';
  constructor(readonly options: Record<string, unknown>) {}
  on() {
    return this;
  }
  connect() {
    this.status = 'ready';
    return Promise.resolve();
  }
  call(...args: unknown[]) {
    const [name, sub, arg] = args.map((a) => String(a).toLowerCase());
    if (name === 'command' && sub === 'info')
      return Promise.resolve([commandTable[arg ?? ''] ?? null]);
    if (name === 'hello')
      return Promise.resolve(['server', 'valkey', 'version', '8.0.1']);
    return Promise.resolve(null);
  }
  callBuffer(...args: unknown[]) {
    sent.push(args);
    if (String(args[0]).toUpperCase() === 'SCAN') {
      return Promise.resolve([
        Buffer.from('0'),
        [Buffer.from('user:1'), Buffer.from([0xff])],
      ]);
    }
    return Promise.resolve(Buffer.from('ok'));
  }
  pipeline() {
    const calls: string[] = [];
    const p = {
      type: () => (calls.push('type'), p),
      pttl: () => (calls.push('pttl'), p),
      exec: () =>
        Promise.resolve(calls.map((c) => [null, c === 'type' ? 'string' : -1])),
    };
    return p;
  }
  quit() {
    return Promise.resolve();
  }
}

jest.mock('ioredis', () => ({ __esModule: true, default: FakeRedis }));

import { MemcachedEngine } from './memcached.engine';
import { MongodbEngine } from './mongodb.engine';
import { RedisEngine, ValkeyEngine } from './redis.engine';

const target = (over: Partial<ConnectionTarget> = {}): ConnectionTarget => ({
  engine: 'redis',
  host: '127.0.0.1',
  port: 6379,
  socket: '',
  database: '2',
  username: 'panel_ro',
  password: 'secret',
  tlsMode: 'disable',
  caCert: '',
  sqlitePath: '',
  authSource: '',
  ...over,
});

const ctx = { ticket: 't' };

describe('RedisEngine', () => {
  beforeEach(() => {
    sent.length = 0;
  });

  it('connects to the database the page picked, with the saved login', async () => {
    const engine = new RedisEngine();
    const pool = await engine.open(target());
    expect(pool.options).toMatchObject({
      host: '127.0.0.1',
      port: 6379,
      db: 2,
      username: 'panel_ro',
      password: 'secret',
      lazyConnect: true,
    });
    expect(await new ValkeyEngine().version(pool)).toBe('Valkey 8.0.1');
  });

  it('lists keys with SCAN and a pattern, never KEYS, binary keys included', async () => {
    const engine = new RedisEngine();
    const pool = await engine.open(target());
    const page = await engine.scan(pool, ctx, {
      database: 2,
      pattern: 'user:*',
      type: '',
      cursor: '',
    });
    expect(sent[0]).toEqual(['SCAN', '0', 'MATCH', 'user:*', 'COUNT', 500]);
    expect(page.cursor).toBe('');
    expect(page.keys.map((k) => [k.name, k.binary, k.type, k.ttlMs])).toEqual([
      ['user:1', false, 'string', null],
      ['\ufffd', true, 'string', null],
    ]);
  });

  it('refuses writes on a read-only connection before sending them', async () => {
    const engine = new RedisEngine();
    const pool = await engine.open(target());
    await expect(
      engine.command(pool, ctx, {
        database: 2,
        args: ['SET', 'k', 'v'],
        readOnly: true,
        timeoutMs: 1000,
      }),
    ).rejects.toMatchObject({ kind: 'read_only' });
    await expect(
      engine.command(pool, ctx, {
        database: 2,
        args: ['FLUSHALL'],
        readOnly: false,
        timeoutMs: 1000,
      }),
    ).rejects.toMatchObject({ kind: 'query_failed' });
    await expect(
      engine.command(pool, ctx, {
        database: 2,
        args: ['KEYS', '*'],
        readOnly: false,
        timeoutMs: 1000,
      }),
    ).rejects.toThrow('SCAN');
    expect(sent).toEqual([]);
    expect(
      await engine.command(pool, ctx, {
        database: 2,
        args: ['GET', 'k'],
        readOnly: true,
        timeoutMs: 1000,
      }),
    ).toBe('ok');
    expect(
      await engine.command(pool, ctx, {
        database: 2,
        args: ['SET', 'k', 'v'],
        readOnly: false,
        timeoutMs: 1000,
      }),
    ).toBe('ok');
  });
});

describe('MongodbEngine', () => {
  it('refuses $out and $merge on a read-only connection before anything is sent', async () => {
    const engine = new MongodbEngine();
    // Nothing listens here: the refusal must come before any network use.
    const pool = await engine.open(
      target({ engine: 'mongodb', port: 1, database: 'app' }),
    );
    try {
      await expect(
        engine.query(pool, ctx, {
          ref: { database: 'app', collection: 'users' },
          operation: 'aggregate',
          body: '[{"$match": {}}, {"$out": "copy"}]',
          readOnly: true,
          timeoutMs: 1000,
          maxDocuments: 10,
        }),
      ).rejects.toMatchObject({ kind: 'read_only' });
      await expect(
        engine.find(pool, ctx, {
          ref: { database: 'app', collection: 'users' },
          filter: '[1]',
          sort: '',
          projection: '',
          cursor: '',
          limit: 10,
          timeoutMs: 1000,
        }),
      ).rejects.toThrow('JSON object');
    } finally {
      await engine.close(pool);
    }
  });

  it('checks the login in its authSource, else the database', async () => {
    const engine = new MongodbEngine();
    const withSource = await engine.open(
      target({ engine: 'mongodb', database: 'app', authSource: 'admin' }),
    );
    const withoutSource = await engine.open(
      target({ engine: 'mongodb', database: 'app' }),
    );
    expect(withSource.client.options.credentials?.source).toBe('admin');
    expect(withoutSource.client.options.credentials?.source).toBe('app');
    expect(withSource.client.options.directConnection).toBe(true);
    await engine.close(withSource);
    await engine.close(withoutSource);
  });
});

describe('MemcachedEngine', () => {
  let server: Server;
  let port = 0;
  const received: string[] = [];

  beforeAll(async () => {
    server = createServer((socket) => {
      socket.on('data', (chunk) => {
        const line = chunk.toString();
        received.push(line);
        if (line.startsWith('version')) socket.write('VERSION 1.6.21\r\n');
        else if (line.startsWith('lru_crawler'))
          socket.write(
            'key=a%3A1 exp=-1 la=1 cas=1 fetch=no cls=1 size=60\r\nkey=b exp=-1 la=1 cas=2 fetch=no cls=1 size=60\r\nEND\r\n',
          );
        else if (line.startsWith('get'))
          socket.write('VALUE a:1 0 5\r\nhello\r\nEND\r\n');
        else if (line.startsWith('set')) socket.write('STORED\r\n');
        else socket.write('ERROR\r\n');
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const address = server.address();
    port = typeof address === 'object' && address ? address.port : 0;
  });

  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('reads the version, lists keys by pattern and opens one', async () => {
    const engine = new MemcachedEngine();
    const pool = await engine.open(target({ engine: 'memcached', port }));
    expect(await engine.version(pool)).toBe('Memcached 1.6.21');
    const page = await engine.scan(pool, ctx, {
      database: 0,
      pattern: 'a:*',
      type: '',
      cursor: '',
    });
    expect(page.keys.map((k) => k.name)).toEqual(['a:1']);
    const value = await engine.value(pool, ctx, {
      database: 0,
      ref: page.keys[0]?.ref ?? '',
      cursor: '',
    });
    expect(value.text).toBe('hello');
  });

  it('runs reads only on a read-only connection, and never flush_all', async () => {
    const engine = new MemcachedEngine();
    const pool = await engine.open(target({ engine: 'memcached', port }));
    await expect(
      engine.command(pool, ctx, {
        database: 0,
        args: ['set', 'k', 'v'],
        readOnly: true,
        timeoutMs: 1000,
      }),
    ).rejects.toMatchObject({ kind: 'read_only' });
    await expect(
      engine.command(pool, ctx, {
        database: 0,
        args: ['flush_all'],
        readOnly: false,
        timeoutMs: 1000,
      }),
    ).rejects.toThrow('flush_all');
    expect(
      await engine.command(pool, ctx, {
        database: 0,
        args: ['set', 'k', 'v', '60'],
        readOnly: false,
        timeoutMs: 1000,
      }),
    ).toBe('STORED');
    expect(received.some((line) => line === 'set k 0 60 1\r\nv\r\n')).toBe(
      true,
    );
  });
});
