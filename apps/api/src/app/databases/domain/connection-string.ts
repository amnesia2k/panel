/**
 * Pasted connection strings, split into the fields a saved connection
 * keeps. The password is pulled out on its own so the string itself is
 * never stored or logged (it would carry the password).
 */

export interface ParsedConnectionString {
  /** The engine the scheme names; mysql:// may still be MariaDB. */
  engine: string;
  host: string;
  port: number | null;
  database: string;
  username: string;
  password: string;
  /** From ?sslmode= / ?ssl= / rediss:// / +srv; undefined when the string doesn't say. */
  tls?: 'disable' | 'require' | 'verify';
  /** Extra query parameters, for engines that need them later (authSource, replicaSet). */
  options: Record<string, string>;
}

const SCHEMES: Record<string, string> = {
  postgres: 'postgresql',
  postgresql: 'postgresql',
  mysql: 'mysql',
  mariadb: 'mariadb',
  redis: 'redis',
  rediss: 'redis',
  mongodb: 'mongodb',
  'mongodb+srv': 'mongodb',
  clickhouse: 'clickhouse',
  https: 'http',
  http: 'http',
  sqlserver: 'mssql',
  mssql: 'mssql',
  neo4j: 'neo4j',
  'neo4j+s': 'neo4j',
  'neo4j+ssc': 'neo4j',
  bolt: 'neo4j',
  'bolt+s': 'neo4j',
  'bolt+ssc': 'neo4j',
  oracle: 'oracle',
  cassandra: 'cassandra',
  scylla: 'cassandra',
  scylladb: 'cassandra',
};

export class ConnectionStringError extends Error {
  override readonly name = 'ConnectionStringError';
}

function tlsFrom(
  scheme: string,
  params: URLSearchParams,
): ParsedConnectionString['tls'] {
  if (scheme === 'rediss' || scheme.endsWith('+s')) return 'verify';
  // Neo4j's +ssc: encrypted, self-signed certificates accepted.
  if (scheme.endsWith('+ssc')) return 'require';
  if (scheme === 'mongodb+srv') return 'verify';
  const mode = (
    params.get('sslmode') ??
    params.get('ssl-mode') ??
    params.get('tls') ??
    params.get('ssl') ??
    ''
  ).toLowerCase();
  if (mode === '') return undefined;
  if (['disable', 'false', '0', 'disabled', 'off'].includes(mode))
    return 'disable';
  if (
    ['verify-full', 'verify-ca', 'verify_identity', 'verify_ca'].includes(mode)
  )
    return 'verify';
  if (['true', '1', 'on'].includes(mode)) return 'verify';
  return 'require';
}

function decode(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new ConnectionStringError(
      'The connection string has a broken %-escape in it.',
    );
  }
}

/** Parses postgres://, mysql://, redis://, mongodb+srv:// and the rest. */
export function parseConnectionString(input: string): ParsedConnectionString {
  const text = input.trim();
  const match = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text);
  if (!match) {
    throw new ConnectionStringError(
      'A connection string starts with its engine, such as postgres:// or mysql://.',
    );
  }
  const scheme = (match[1] ?? '').toLowerCase();
  const engine = SCHEMES[scheme];
  if (!engine) {
    throw new ConnectionStringError(
      `The panel doesn't know ${scheme}:// connection strings.`,
    );
  }
  if (engine === 'mssql' && text.slice(match[0].length).includes(';')) {
    return parseJdbcSqlServer(text.slice(match[0].length));
  }
  // MongoDB allows several hosts (a replica set): keep the first for the
  // fields and the rest as an option, since WHATWG URL rejects commas.
  const rest = text.slice(match[0].length);
  // Credentials end at the last @ before the path; a password with / or ?
  // in it must be %-escaped, as in every client's connection strings.
  const pathStart = rest.search(/[/?]/);
  const authority = pathStart === -1 ? rest : rest.slice(0, pathStart);
  const at = authority.lastIndexOf('@');
  const auth = at === -1 ? '' : rest.slice(0, at);
  const afterAuth = at === -1 ? rest : rest.slice(at + 1);
  const hostEnd = afterAuth.search(/[/?]/);
  const hostPart = hostEnd === -1 ? afterAuth : afterAuth.slice(0, hostEnd);
  const tail = hostEnd === -1 ? '' : afterAuth.slice(hostEnd);
  const hosts = hostPart.split(',').filter(Boolean);
  if (hosts.length === 0) {
    throw new ConnectionStringError('The connection string has no host.');
  }

  let url: URL;
  try {
    url = new URL(`placeholder://${hosts[0]}${tail}`);
  } catch {
    throw new ConnectionStringError("The connection string couldn't be read.");
  }
  const colon = auth.indexOf(':');
  const username = decode(colon === -1 ? auth : auth.slice(0, colon));
  const password = colon === -1 ? '' : decode(auth.slice(colon + 1));
  const port = url.port === '' ? null : Number(url.port);
  const params = url.searchParams;
  const options: Record<string, string> = {};
  for (const [key, value] of params) options[key] = value;
  if (hosts.length > 1) options.hosts = hosts.join(',');

  let database = decode(url.pathname.replace(/^\//, ''));
  // Redis names its database by number: redis://host:6379/2.
  if (engine === 'redis' && database !== '' && !/^\d{1,2}$/.test(database)) {
    throw new ConnectionStringError(
      'A Redis database is a number from 0 to 15.',
    );
  }
  if (engine === 'mssql' && database === '' && params.get('database')) {
    database = params.get('database') ?? '';
  }

  return {
    engine,
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port,
    database,
    username,
    password,
    tls: tlsFrom(scheme, params),
    options,
  };
}

/**
 * SQL Server's own form, as JDBC and Azure show it:
 * sqlserver://host:1433;databaseName=app;user=me;password=…;encrypt=true
 */
function parseJdbcSqlServer(rest: string): ParsedConnectionString {
  const [address = '', ...pairs] = rest.split(';');
  // A Map, not an object: the keys come from the pasted text.
  const options = new Map<string, string>();
  for (const pair of pairs) {
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    options.set(pair.slice(0, eq).trim().toLowerCase(), pair.slice(eq + 1).trim());
  }
  const option = (key: string) => options.get(key) ?? '';
  // host, host:port, or host\instance (named instances use the Browser
  // service on UDP 1434, which the panel doesn't ask: give the port).
  const match = /^\[?([^\]\\:]+)\]?(?::(\d+))?/.exec(address);
  if (!match?.[1]) throw new ConnectionStringError('The connection string has no host.');
  const encrypt = option('encrypt').toLowerCase();
  const trust = option('trustservercertificate').toLowerCase() === 'true';
  return {
    engine: 'mssql',
    host: match[1],
    port: match[2] ? Number(match[2]) : null,
    database: option('databasename') || option('database'),
    username: option('user') || option('username'),
    password: option('password'),
    tls:
      encrypt === 'false'
        ? 'disable'
        : encrypt === ''
          ? undefined
          : trust
            ? 'require'
            : 'verify',
    // Nothing else in the string is used; the password never goes in here.
    options: {},
  };
}
