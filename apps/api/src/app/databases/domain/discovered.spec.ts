import type { DiscoveredDatabase } from '@panel/protocol';
import type { SavedConnection } from './connection';
import { matchingConnections, toDiscoveredView } from './discovered';

const found = (over: Partial<DiscoveredDatabase>): DiscoveredDatabase => ({
  engine: 'postgresql',
  version: '17.2',
  host: '127.0.0.1',
  port: 5432,
  socket: '/run/postgresql/.s.PGSQL.5432',
  path: '',
  owner: 'postgres',
  source: 'process',
  container: '',
  installedByPanel: true,
  ...over,
});

const saved = (over: Partial<SavedConnection>): SavedConnection =>
  ({
    id: 'c1',
    engine: 'postgresql',
    host: '',
    port: 0,
    socket: '',
    sqlitePath: '',
    ...over,
  }) as SavedConnection;

describe('matchingConnections', () => {
  it('matches by socket, by local port, and by SQLite path', () => {
    expect(
      matchingConnections(found({}), [
        saved({ socket: '/run/postgresql/.s.PGSQL.5432' }),
      ]),
    ).toHaveLength(1);
    expect(
      matchingConnections(found({}), [
        saved({ host: '127.0.0.1', port: 5432 }),
      ]),
    ).toHaveLength(1);
    expect(
      matchingConnections(found({}), [
        saved({ host: 'db.example.com', port: 5432 }),
      ]),
    ).toHaveLength(0);
    expect(
      matchingConnections(
        found({
          engine: 'sqlite',
          path: '/srv/app/db.sqlite',
          port: 0,
          socket: '',
        }),
        [saved({ engine: 'sqlite', sqlitePath: '/srv/app/db.sqlite' })],
      ),
    ).toHaveLength(1);
  });

  it('treats MySQL and MariaDB as one family', () => {
    expect(
      matchingConnections(
        found({ engine: 'mariadb', port: 3306, socket: '' }),
        [saved({ engine: 'mysql', host: 'localhost', port: 3306 })],
      ),
    ).toHaveLength(1);
  });

  it('treats Redis and Valkey as one family', () => {
    expect(
      matchingConnections(found({ engine: 'valkey', port: 6379, socket: '' }), [
        saved({ engine: 'redis', host: '127.0.0.1', port: 6379 }),
      ]),
    ).toHaveLength(1);
  });

  it('says what the page may offer', () => {
    const redis = toDiscoveredView(
      found({ engine: 'redis', port: 6379, socket: '' }),
      [],
    );
    expect(redis.supported).toBe(true);
    expect(redis.canCreateAccess).toBe(true);
    const memcached = toDiscoveredView(
      found({ engine: 'memcached', port: 11211, socket: '' }),
      [],
    );
    expect(memcached.supported).toBe(true);
    expect(memcached.canCreateAccess).toBe(false);
    const clickhouse = toDiscoveredView(
      found({ engine: 'clickhouse', port: 8123, socket: '' }),
      [],
    );
    // 7.5's HTTP adapters: opened from discovery like the rest, but no
    // "Let the panel log in" (a container's own admin login is used).
    expect(clickhouse.supported).toBe(true);
    expect(clickhouse.canCreateAccess).toBe(false);
    expect(toDiscoveredView(found({}), []).canCreateAccess).toBe(true);
  });
});
