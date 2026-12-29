import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import { HelperRpcError } from '../../../common/helper/helper-rpc.errors';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import { isIP } from 'node:net';
import { REAUTH_WINDOW_MS } from '../databases.constants';
import { isTunnelled, type SavedConnection } from '../domain/connection';
import { DatabaseError, toDatabaseError } from '../domain/database-error';
import {
  databaseHttpException,
  driverPackHttpException,
} from '../domain/database-exception';
import {
  DriverPackError,
  DriverPackMissingError,
} from '../domain/driver-packs';
import {
  NetworkRefusedError,
  resolveDatabaseHost,
  type Lookup,
} from '../domain/network-guard';
import { CouchQueryError } from '../domain/couch-query';
import { InfluxQueryError } from '../domain/influx';
import { MongoQueryError } from '../domain/mongo-query';
import { RowsQueryError } from '../domain/rows-query';
import { SearchRequestError } from '../domain/search-request';
import {
  checkTunnelTargetName,
  DEFAULT_SSH_PORT,
  SshTunnelError,
} from '../domain/ssh-tunnel';
import { ChangeGuardError, ChangeRefusedError } from '../engines/data-change';
import {
  DATABASE_ENGINES,
  type CallContext,
  type ConnectionTarget,
  type DatabaseEngine,
} from '../engines/database-engine';
import type { DocumentEngine } from '../engines/document-engine';
import type { GraphEngine } from '../engines/graph-engine';
import {
  isDocument,
  isGraph,
  isKeyValue,
  isRelational,
  isSearch,
  isTimeSeries,
  type AnyEngine,
} from '../engines/engine-models';
import type { KeyValueEngine } from '../engines/key-value-engine';
import type { SearchEngine } from '../engines/search-engine';
import type { TimeSeriesEngine } from '../engines/time-series-engine';
import { DatabasePoolsService } from './database-pools.service';
import {
  DatabaseSecretsService,
  SecretsKeyError,
} from './database-secrets.service';
import {
  DatabaseTunnelsService,
  type OpenTunnel,
  type TunnelReport,
} from './database-tunnels.service';

/** DI token for the DNS lookup the network guard uses (tests pass a fake). */
export const DNS_LOOKUP = Symbol('DNS_LOOKUP');

/** A Unix socket a database listens on; nowhere else on the disk. */
const SOCKET_PATH = /^\/(?:run|var\/run|tmp)\/[A-Za-z0-9._/-]+$/;

export interface ModelScope<E extends AnyEngine> {
  engine: E;
  pool: unknown;
  ctx: CallContext;
  /** The database the request works in (asked for, or the connection's own). */
  database: string;
}

export type RunScope = ModelScope<DatabaseEngine>;

/** Where the driver connects, and the tunnel under it when there is one. */
interface OpenedTarget {
  target: ConnectionTarget;
  tunnel?: OpenTunnel;
}

/**
 * Everything between a saved connection and a running query: the network
 * guard, decrypting the password, the pool, and turning every failure into
 * an error the page can show without a secret in it.
 */
@Injectable()
export class DatabaseRunnerService {
  private readonly engines: Map<string, AnyEngine>;
  /** Tunnels under open pools, by pool key: their forwarding errors explain a driver's "connection closed". */
  private readonly tunnels = new Map<string, OpenTunnel>();

  constructor(
    @Inject(DATABASE_ENGINES) engines: AnyEngine[],
    @Inject(DNS_LOOKUP) private readonly lookup: Lookup,
    @Inject(HELPER_RPC) private readonly helper: HelperRpc,
    private readonly secrets: DatabaseSecretsService,
    private readonly pools: DatabasePoolsService,
    // Defaulted so a test that builds the runner by hand needn't pass it.
    private readonly tunnelService: DatabaseTunnelsService = new DatabaseTunnelsService(),
  ) {
    this.engines = new Map(engines.map((engine) => [engine.id, engine]));
  }

  /** The adapter for an engine, whatever its data model. */
  anyEngine(id: string): AnyEngine {
    const engine = this.engines.get(id);
    if (!engine)
      throw new BadRequestException(
        `The panel can't open ${id} databases yet.`,
      );
    return engine;
  }

  /** A relational (SQL) adapter; other models have their own pages. */
  engine(id: string): DatabaseEngine {
    const engine = this.anyEngine(id);
    if (!isRelational(engine)) throw this.wrongModel(engine);
    return engine;
  }

  keyValueEngine(id: string): KeyValueEngine {
    const engine = this.anyEngine(id);
    if (!isKeyValue(engine)) throw this.wrongModel(engine);
    return engine;
  }

  documentEngine(id: string): DocumentEngine {
    const engine = this.anyEngine(id);
    if (!isDocument(engine)) throw this.wrongModel(engine);
    return engine;
  }

  searchEngine(id: string): SearchEngine {
    const engine = this.anyEngine(id);
    if (!isSearch(engine)) throw this.wrongModel(engine);
    return engine;
  }

  timeSeriesEngine(id: string): TimeSeriesEngine {
    const engine = this.anyEngine(id);
    if (!isTimeSeries(engine)) throw this.wrongModel(engine);
    return engine;
  }

  graphEngine(id: string): GraphEngine {
    const engine = this.anyEngine(id);
    if (!isGraph(engine)) throw this.wrongModel(engine);
    return engine;
  }

  private wrongModel(engine: AnyEngine): BadRequestException {
    const what: Record<AnyEngine['model'], string> = {
      relational: 'a SQL database',
      'key-value': 'a key-value store',
      document: 'a document database',
      search: 'a search engine',
      'time-series': 'a time-series database',
      graph: 'a graph database',
    };
    return new BadRequestException(
      `${engine.label} is ${what[engine.model]}; open it from its own page.`,
    );
  }

  allEngines(): AnyEngine[] {
    return [...this.engines.values()];
  }

  /** Checks a socket path is one a database would use. */
  checkSocket(socket: string): void {
    if (socket !== '' && (!SOCKET_PATH.test(socket) || socket.includes('..'))) {
      throw new BadRequestException(
        'A database socket lives under /run, /var/run or /tmp.',
      );
    }
  }

  /**
   * Resolves and checks the host now (on save), so a refused address is
   * said up front. Through a tunnel, the jump host is checked here like
   * any host; the database behind it only by its name, since only the
   * jump host can resolve it (when the tunnel opens).
   */
  async checkHost(
    connection: Pick<
      SavedConnection,
      'engine' | 'socket' | 'host' | 'allowPrivate' | 'sshHost'
    >,
  ): Promise<{ local: boolean }> {
    if (connection.engine === 'sqlite' || connection.socket !== '')
      return { local: true };
    try {
      if (isTunnelled(connection)) {
        checkTunnelTargetName(connection.host);
        await resolveDatabaseHost(
          connection.sshHost ?? '',
          connection.allowPrivate,
          this.lookup,
        );
        return { local: false };
      }
      return await resolveDatabaseHost(
        connection.host,
        connection.allowPrivate,
        this.lookup,
      );
    } catch (error) {
      throw this.toHttp(error, []);
    }
  }

  private async target(
    connection: SavedConnection,
    database: string,
    report?: TunnelReport,
  ): Promise<OpenedTarget> {
    const password = this.secrets.decrypt(connection.secretCiphertext);
    const base: ConnectionTarget = {
      engine: connection.engine,
      host: '',
      port: connection.port,
      socket: connection.socket,
      database,
      username: connection.username,
      password,
      tlsMode: connection.tlsMode,
      caCert: connection.caCert,
      sqlitePath: connection.sqlitePath,
      authSource: connection.authSource,
    };
    if (connection.engine === 'sqlite' || connection.socket !== '')
      return { target: base };
    if (isTunnelled(connection))
      return this.tunnelTarget(connection, base, report);
    // Resolved on every open, and the checked address is what the driver
    // connects to: a name can't be re-pointed at an internal address
    // between the check and the connection.
    const resolved = await resolveDatabaseHost(
      connection.host,
      connection.allowPrivate,
      this.lookup,
    );
    return {
      target: {
        ...base,
        host: resolved.address,
        servername: resolved.servername,
      },
    };
  }

  /**
   * Opens the SSH tunnel and points the driver at its local end. The jump
   * host goes through the network guard here; the database behind it is
   * checked as the jump host resolves it (DatabaseTunnelsService). TLS to
   * the database still runs end to end, checked against its own name.
   */
  private async tunnelTarget(
    connection: SavedConnection,
    base: ConnectionTarget,
    report?: TunnelReport,
  ): Promise<OpenedTarget> {
    const jumpName = connection.sshHost ?? '';
    const jump = await resolveDatabaseHost(
      jumpName,
      connection.allowPrivate,
      this.lookup,
    );
    const tunnel = await this.tunnelService.open(
      {
        jumpAddress: jump.address,
        jumpName,
        jumpPort: connection.sshPort || DEFAULT_SSH_PORT,
        username: connection.sshUser ?? '',
        privateKey: this.secrets.decrypt(connection.sshKeyCiphertext ?? ''),
        passphrase: this.secrets.decrypt(
          connection.sshPassphraseCiphertext ?? '',
        ),
        hostKey: report
          ? (connection.sshHostKey ?? '')
          : this.pinned(connection),
        targetHost: connection.host,
        targetPort: connection.port,
      },
      report,
    );
    const name = connection.host.replace(/^\[|\]$/g, '');
    return {
      target: {
        ...base,
        host: '127.0.0.1',
        port: tunnel.port,
        servername: isIP(name) === 0 ? name : undefined,
      },
      tunnel,
    };
  }

  /** A saved tunnel always has a pinned key; one without is refused, never trusted on sight. */
  private pinned(connection: SavedConnection): string {
    const hostKey = connection.sshHostKey ?? '';
    if (hostKey === '')
      throw new SshTunnelError(
        'host_key_changed',
        'This connection has no confirmed fingerprint for its jump host. Edit it, press Test, check the fingerprint, and save.',
      );
    return hostKey;
  }

  /**
   * Runs `work` with a pool for this connection and database. Every error
   * leaves as an HTTP error with the password scrubbed from its message.
   */
  run<T>(
    session: RequestSession,
    connection: SavedConnection,
    requestedDatabase: string | undefined,
    work: (scope: RunScope) => Promise<T>,
  ): Promise<T> {
    return this.runWith(
      this.engine(connection.engine),
      session,
      connection,
      requestedDatabase,
      work,
    );
  }

  /** run, for a key-value connection (the database is its number, as text). */
  runKeyValue<T>(
    session: RequestSession,
    connection: SavedConnection,
    requestedDatabase: string | undefined,
    work: (scope: ModelScope<KeyValueEngine>) => Promise<T>,
  ): Promise<T> {
    return this.runWith(
      this.keyValueEngine(connection.engine),
      session,
      connection,
      requestedDatabase,
      work,
    );
  }

  runDocument<T>(
    session: RequestSession,
    connection: SavedConnection,
    requestedDatabase: string | undefined,
    work: (scope: ModelScope<DocumentEngine>) => Promise<T>,
  ): Promise<T> {
    return this.runWith(
      this.documentEngine(connection.engine),
      session,
      connection,
      requestedDatabase,
      work,
    );
  }

  runSearch<T>(
    session: RequestSession,
    connection: SavedConnection,
    work: (scope: ModelScope<SearchEngine>) => Promise<T>,
  ): Promise<T> {
    return this.runWith(
      this.searchEngine(connection.engine),
      session,
      connection,
      undefined,
      work,
    );
  }

  runTimeSeries<T>(
    session: RequestSession,
    connection: SavedConnection,
    work: (scope: ModelScope<TimeSeriesEngine>) => Promise<T>,
  ): Promise<T> {
    return this.runWith(
      this.timeSeriesEngine(connection.engine),
      session,
      connection,
      undefined,
      work,
    );
  }

  runGraph<T>(
    session: RequestSession,
    connection: SavedConnection,
    requestedDatabase: string | undefined,
    work: (scope: ModelScope<GraphEngine>) => Promise<T>,
  ): Promise<T> {
    return this.runWith(
      this.graphEngine(connection.engine),
      session,
      connection,
      requestedDatabase,
      work,
    );
  }

  /** run, for what every model has (Test connection's version check). */
  runAny<T>(
    session: RequestSession,
    connection: SavedConnection,
    work: (scope: ModelScope<AnyEngine>) => Promise<T>,
  ): Promise<T> {
    return this.runWith(
      this.anyEngine(connection.engine),
      session,
      connection,
      undefined,
      work,
    );
  }

  private async runWith<E extends AnyEngine, T>(
    engine: E,
    session: RequestSession,
    connection: SavedConnection,
    requestedDatabase: string | undefined,
    work: (scope: ModelScope<E>) => Promise<T>,
  ): Promise<T> {
    const database = requestedDatabase || connection.database;
    const key = engine.capabilities.poolPerDatabase
      ? `${connection.id}:${connection.updatedAt}:${database}`
      : `${connection.id}:${connection.updatedAt}`;
    let secrets: string[] = [];
    try {
      return await this.pools.use(
        key,
        connection.id,
        engine,
        async (onClose) => {
          const { target, tunnel } = await this.target(connection, database);
          secrets = [target.password];
          if (!tunnel) return engine.open(target);
          try {
            const pool = await engine.open(target);
            this.tunnels.set(key, tunnel);
            onClose(() => {
              this.tunnels.delete(key);
              return tunnel.close();
            });
            // A tunnel that drops (the jump host restarted) takes its
            // pools with it, so the next request opens a fresh one.
            tunnel.onClosed(() => {
              if (this.tunnels.get(key) === tunnel)
                void this.pools.closeConnection(connection.id);
            });
            return pool;
          } catch (error) {
            await tunnel.close();
            throw error;
          }
        },
        (pool) =>
          work({
            engine,
            pool,
            ctx: { ticket: session.helperTicket },
            database,
          }),
      );
    } catch (caught) {
      // A driver's "connection closed" is the jump host refusing to
      // forward: say that instead.
      const error: unknown = this.tunnels.get(key)?.forwardError ?? caught;
      if (secrets.length === 0 && connection.secretCiphertext !== '') {
        try {
          secrets = [this.secrets.decrypt(connection.secretCiphertext)];
        } catch {
          // The error below is what matters.
        }
      }
      throw this.toHttp(error, secrets);
    }
  }

  /**
   * Same as run, for a connection that isn't saved yet (Test connection).
   * With a tunnel, `report` learns the jump host's fingerprint, and a
   * jump host with no pinned key yet is trusted for this one test only.
   */
  async runUnsaved<T>(
    session: RequestSession,
    connection: SavedConnection,
    work: (scope: ModelScope<AnyEngine>) => Promise<T>,
    report: TunnelReport = {},
  ): Promise<T> {
    const engine = this.anyEngine(connection.engine);
    let password = '';
    let pool: unknown;
    let tunnel: OpenTunnel | undefined;
    try {
      const opened = await this.target(connection, connection.database, report);
      tunnel = opened.tunnel;
      password = opened.target.password;
      pool = await engine.open(opened.target);
      return await work({
        engine,
        pool,
        ctx: { ticket: session.helperTicket },
        database: connection.database,
      });
    } catch (error) {
      throw this.toHttp(tunnel?.forwardError ?? error, [password]);
    } finally {
      if (pool !== undefined) await engine.close(pool).catch(() => undefined);
      await tunnel?.close();
    }
  }

  toHttp(error: unknown, secrets: readonly string[]): HttpException {
    if (error instanceof HttpException) return error;
    if (error instanceof HelperRpcError) return toHttpException(error);
    if (
      error instanceof DriverPackMissingError ||
      error instanceof DriverPackError
    )
      return driverPackHttpException(error);
    if (error instanceof SshTunnelError) {
      return databaseHttpException(
        new DatabaseError(
          error.failure === 'host_key_changed'
            ? 'ssh_host_key_changed'
            : 'ssh_failed',
          error.message,
        ),
        error.seenHostKey ? { seenHostKey: error.seenHostKey } : {},
      );
    }
    if (error instanceof NetworkRefusedError) {
      return databaseHttpException(
        new DatabaseError('network_refused', error.message),
      );
    }
    if (
      error instanceof RowsQueryError ||
      error instanceof MongoQueryError ||
      error instanceof CouchQueryError ||
      error instanceof SearchRequestError ||
      error instanceof InfluxQueryError
    )
      return new BadRequestException(error.message);
    if (error instanceof ChangeRefusedError) {
      return new HttpException(
        { message: error.message, code: ErrorCodes.DATABASE_CHANGE_REFUSED },
        HttpStatus.BAD_REQUEST,
      );
    }
    if (error instanceof ChangeGuardError) {
      return new HttpException(
        { message: error.message, code: ErrorCodes.DATABASE_CHANGE_GUARD },
        HttpStatus.CONFLICT,
      );
    }
    if (error instanceof SecretsKeyError)
      return new InternalServerErrorException(error.message);
    return databaseHttpException(toDatabaseError(error, secrets));
  }

  /**
   * Running a statement that may change data needs a read-write
   * connection, an admin, and the password within the last 5 minutes. The
   * helper keeps when the password was last checked (auth.session).
   */
  async requireWriteAccess(
    session: RequestSession,
    connection: SavedConnection,
  ): Promise<void> {
    if (session.role !== 'admin') {
      throw new ForbiddenException(
        'Only admins can change data. Your queries run read-only.',
      );
    }
    if (connection.readOnly) {
      throw new BadRequestException(
        'This connection is read-only. An admin can switch it to read-write in its settings.',
      );
    }
    await this.requireFreshPassword(
      session,
      'Confirm your password to run statements that change data.',
    );
  }

  /**
   * The password within the last 5 minutes (the re-auth flow), for actions
   * that touch a live database without changing its data: ending someone
   * else's query. The helper keeps when the password was last checked.
   */
  async requireFreshPassword(
    session: RequestSession,
    message: string,
  ): Promise<void> {
    let lastAuthAt: string;
    try {
      lastAuthAt = (
        await this.helper.call('auth.session', {}, session.helperTicket)
      ).lastAuthAt;
    } catch (error) {
      throw toHttpException(error);
    }
    const checkedAt = Date.parse(lastAuthAt);
    if (
      !Number.isFinite(checkedAt) ||
      Date.now() - checkedAt > REAUTH_WINDOW_MS
    ) {
      throw new HttpException(
        { message, code: ErrorCodes.REAUTH_REQUIRED },
        HttpStatus.FORBIDDEN,
      );
    }
  }
}
