import type { DiscoveredDatabase } from '@panel/protocol';
import { isSupportedEngine } from '../databases.constants';
import type { SavedConnection } from './connection';

/** MySQL and MariaDB answer the same way; a saved "mysql" matches a found MariaDB. */
function family(engine: string): string {
  return engine === 'mariadb' ? 'mysql' : engine;
}

const LOCAL_HOSTS = new Set(['', '127.0.0.1', '::1', 'localhost']);

/** The saved connections that point at a database found on this server. */
export function matchingConnections(
  found: DiscoveredDatabase,
  connections: readonly SavedConnection[],
): SavedConnection[] {
  return connections.filter((c) => {
    if (family(c.engine) !== family(found.engine)) return false;
    if (found.engine === 'sqlite')
      return c.sqlitePath !== '' && c.sqlitePath === found.path;
    if (found.socket !== '' && c.socket === found.socket) return true;
    return (
      found.port !== 0 &&
      c.port === found.port &&
      LOCAL_HOSTS.has(c.host) &&
      c.socket === ''
    );
  });
}

/** Engines the panel can create its own login on (DatabaseAccessEngine). */
export function canCreateAccess(
  engine: string,
): engine is 'postgresql' | 'mysql' | 'mariadb' {
  return engine === 'postgresql' || engine === 'mysql' || engine === 'mariadb';
}

export interface DiscoveredView extends DiscoveredDatabase {
  /** Saved connections to it, so the page can open one straight away. */
  connectionIds: string[];
  /** The API has an adapter for this engine (7.1: PostgreSQL, MySQL/MariaDB, SQLite). */
  supported: boolean;
  /** "Let the panel log in" is offered. */
  canCreateAccess: boolean;
}

export function toDiscoveredView(
  found: DiscoveredDatabase,
  connections: readonly SavedConnection[],
): DiscoveredView {
  return {
    ...found,
    connectionIds: matchingConnections(found, connections).map((c) => c.id),
    supported: isSupportedEngine(found.engine),
    canCreateAccess: canCreateAccess(found.engine) && found.source !== 'file',
  };
}
