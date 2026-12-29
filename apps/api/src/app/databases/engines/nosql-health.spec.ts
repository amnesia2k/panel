import { memcachedOverviewFrom } from './memcached.health';
import {
  isClientOp,
  mongoFigures,
  mongoReplication,
  opRow,
} from './mongodb.health';
import {
  clientRow,
  parseClientList,
  parseInfo,
  redisOverviewFrom,
  redisReplication,
  slowlogQueries,
} from './redis.health';

const INFO = [
  '# Server',
  'redis_version:7.4.1',
  'uptime_in_seconds:3600',
  '# Clients',
  'connected_clients:12',
  'maxclients:10000',
  '# Memory',
  'used_memory:943718400',
  'maxmemory:1048576000',
  'maxmemory_policy:allkeys-lru',
  '# Persistence',
  'rdb_last_bgsave_status:err',
  '# Stats',
  'keyspace_hits:900',
  'keyspace_misses:100',
  'evicted_keys:42',
  '# Replication',
  'role:master',
  'connected_slaves:1',
  'slave0:ip=10.0.0.2,port=6379,state=online,offset=123,lag=1',
  '# Keyspace',
  'db0:keys=1500,expires=10,avg_ttl=0',
  'db3:keys=7,expires=0,avg_ttl=0',
  '',
].join('\r\n');

describe('Redis health', () => {
  it('reads memory, evictions, hit rate, clients and keys per database from INFO', () => {
    const overview = redisOverviewFrom(parseInfo(INFO), 'Redis 7.4.1');
    expect(overview.uptimeSeconds).toBe(3600);
    expect(overview.connections).toEqual({ used: 12, max: 10_000 });
    expect(overview.databases).toEqual([
      { name: 'db0', bytes: null, items: 1500 },
      { name: 'db3', bytes: null, items: 7 },
    ]);
    const figure = (label: string) =>
      overview.health.find((f) => f.label === label);
    // 900 MB of a 1000 MB limit: past the 90% warning.
    expect(figure('Memory used')).toMatchObject({
      value: 943_718_400,
      warn: true,
    });
    expect(figure('Memory used')?.hint).toMatch(/allkeys-lru/);
    expect(figure('Evicted keys')?.value).toBe(42);
    expect(figure('Keyspace hit rate')?.value).toBe(90);
    expect(figure('Last save to disk')).toMatchObject({
      value: 'err',
      warn: true,
    });
    expect(overview.replication).toEqual({
      role: 'primary',
      detail: '1 replica copy this server.',
      replicas: [{ name: '10.0.0.2:6379', state: 'online', lagSeconds: 1 }],
    });
  });

  it('says a replica follows its primary, and an unlimited server has no memory warning', () => {
    const info = parseInfo(
      'role:slave\nmaster_host:10.0.0.1\nmaster_port:6379\nmaster_link_status:up\nmaster_last_io_seconds_ago:2\nused_memory:100\nmaxmemory:0\n',
    );
    expect(redisReplication(info)).toMatchObject({
      role: 'replica',
      detail: 'Replicating from 10.0.0.1:6379, link up, last heard 2 s ago.',
    });
    const memory = redisOverviewFrom(info, 'Redis 7').health[0];
    expect(memory?.warn).toBe(false);
    expect(memory?.hint).toMatch(/No memory limit/);
  });

  it('lists clients by their last command name, never its arguments', () => {
    const clients = parseClientList(
      'id=3 addr=127.0.0.1:50000 laddr=127.0.0.1:6379 fd=8 name=worker age=120 idle=5 flags=b db=2 cmd=blpop user=app\n' +
        'id=4 addr=10.0.0.2:6379 name= age=9 idle=0 flags=S db=0 cmd=replconf user=default\n',
    );
    expect(clients.map(clientRow)).toEqual([
      {
        id: '3',
        user: 'app',
        database: 'db2',
        client: '127.0.0.1:50000 (worker)',
        state: 'connected, idle 5 s',
        waiting: 'a blocking command (BLPOP, XREAD…)',
        ageSeconds: 120,
        query: 'blpop',
      },
      expect.objectContaining({ id: '4', state: 'replica, idle 0 s' }),
    ]);
  });

  it('reads SLOWLOG entries as one call each', () => {
    expect(
      slowlogQueries([
        [14, 1_700_000_000, 25_000, ['KEYS', '*'], '127.0.0.1:1', ''],
        'junk',
      ]),
    ).toEqual([
      { query: 'KEYS *', calls: 1, totalMs: 25, meanMs: 25, rows: null },
    ]);
  });
});

describe('MongoDB health', () => {
  it('reads opcounters and the cache from serverStatus', () => {
    const figures = mongoFigures({
      opcounters: {
        query: 10,
        insert: 2,
        update: 3,
        delete: 0,
        command: 99,
      },
      wiredTiger: {
        cache: {
          'bytes currently in the cache': 97,
          'maximum bytes configured': 100,
        },
      },
      mem: { resident: 2 },
    });
    expect(figures.map((f) => [f.label, f.value, f.warn])).toEqual([
      ['Queries', 10, false],
      ['Inserts', 2, false],
      ['Updates', 3, false],
      ['Deletes', 0, false],
      ['Commands', 99, false],
      ['WiredTiger cache used', 97, true],
      ['Memory used', 2 * 1024 * 1024, false],
    ]);
  });

  it('tells a standalone server from a replica set member and its lag', () => {
    expect(mongoReplication({ isWritablePrimary: true }, null).role).toBe(
      'standalone',
    );
    const t = new Date('2026-12-28T10:00:00Z');
    expect(
      mongoReplication(
        { setName: 'rs0', isWritablePrimary: true },
        {
          members: [
            { name: 'a:27017', stateStr: 'PRIMARY', optimeDate: t },
            {
              name: 'b:27017',
              stateStr: 'SECONDARY',
              optimeDate: new Date(t.getTime() - 4_000),
            },
          ],
        },
      ),
    ).toEqual({
      role: 'primary',
      detail: 'Replica set rs0, 2 members.',
      replicas: [
        { name: 'a:27017', state: 'PRIMARY', lagSeconds: 0 },
        { name: 'b:27017', state: 'SECONDARY', lagSeconds: 4 },
      ],
    });
    expect(
      mongoReplication({ setName: 'rs0', secondary: true }, null).detail,
    ).toMatch(/clusterMonitor/);
  });

  it("lists clients' operations, not its own currentOp or internal threads", () => {
    const op = {
      desc: 'conn42',
      opid: 1234,
      active: true,
      secs_running: 7,
      op: 'query',
      ns: 'shop.orders',
      client: '127.0.0.1:5000',
      appName: 'api',
      effectiveUsers: [{ user: 'app', db: 'admin' }],
      command: { find: 'orders', filter: { total: { $gt: 5 } } },
    };
    expect(isClientOp(op)).toBe(true);
    expect(isClientOp({ desc: 'conn1', command: { currentOp: 1 } })).toBe(
      false,
    );
    expect(isClientOp({ desc: 'TTLMonitor' })).toBe(false);
    expect(opRow(op, (d) => JSON.stringify(d))).toEqual({
      id: '1234',
      user: 'app',
      database: 'shop',
      client: '127.0.0.1:5000 (api)',
      state: 'query',
      waiting: '',
      ageSeconds: 7,
      query: '{"find":"orders","filter":{"total":{"$gt":5}}}',
    });
  });
});

describe('Memcached health', () => {
  it('reads memory, hit rate, evictions and connections from stats', () => {
    const overview = memcachedOverviewFrom(
      {
        version: '1.6.21',
        uptime: '60',
        curr_connections: '3',
        bytes: '96',
        limit_maxbytes: '100',
        curr_items: '5',
        get_hits: '3',
        get_misses: '1',
        evictions: '9',
      },
      { maxconns: '1024' },
    );
    expect(overview.version).toBe('Memcached 1.6.21');
    expect(overview.connections).toEqual({ used: 3, max: 1024 });
    expect(overview.databases).toEqual([
      { name: 'cache', bytes: 96, items: 5 },
    ]);
    expect(overview.health.map((f) => [f.label, f.value, f.warn])).toEqual([
      ['Memory used', 96, true],
      ['Hit rate', 75, false],
      ['Evictions', 9, false],
    ]);
    expect(overview.replication.role).toBe('standalone');
  });
});
