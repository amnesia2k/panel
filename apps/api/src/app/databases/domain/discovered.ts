import type { DiscoveredDatabase } from '@panel/protocol';
import { isSupportedEngine } from '../databases.constants';
import { isTunnelled, type SavedConnection } from './connection';

/**
 * Engines that speak the same protocol match each other: a saved "mysql"
 * matches a found MariaDB, a saved "redis" a found Valkey.
 */
function family(engine: string): string {
  if (engine === 'mariadb') return 'mysql';
  if (engine === 'valkey') return 'redis';
  return engine;
}

const LOCAL_HOSTS = new Set(['', '127.0.0.1', '::1', 'localhost']);

/** The saved connections that point at a database found on this server. */
export function matchingConnections(
  found: DiscoveredDatabase,
  connections: readonly SavedConnection[],
): SavedConnection[] {
  return connections.filter((c) => {
    if (family(c.engine) !== family(found.engine)) return false;
    // localhost behind a jump host is another server's database.
    if (isTunnelled(c)) return false;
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
export const ACCESS_ENGINES = [
  'postgresql',
  'mysql',
  'mariadb',
  'redis',
  'valkey',
  'mongodb',
] as const;
export type AccessEngine = (typeof ACCESS_ENGINES)[number];

export function canCreateAccess(engine: string): engine is AccessEngine {
  return (ACCESS_ENGINES as readonly string[]).includes(engine);
}

export interface DiscoveredView extends DiscoveredDatabase {
  /** Saved connections to it, so the page can open one straight away. */
  connectionIds: string[];
  /** The API has an adapter for this engine. */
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
