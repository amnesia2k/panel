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
import { REAUTH_WINDOW_MS } from '../databases.constants';
import type { SavedConnection } from '../domain/connection';
import { DatabaseError, toDatabaseError } from '../domain/database-error';
import { databaseHttpException } from '../domain/database-exception';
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
import { ChangeGuardError, ChangeRefusedError } from '../engines/data-change';
import {
  DATABASE_ENGINES,
  type CallContext,
  type ConnectionTarget,
  type DatabaseEngine,
} from '../engines/database-engine';
import type { DocumentEngine } from '../engines/document-engine';
import {
  isDocument,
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

/**
 * Everything between a saved connection and a running query: the network
 * guard, decrypting the password, the pool, and turning every failure into
 * an error the page can show without a secret in it.
 */
@Injectable()
export class DatabaseRunnerService {
  private readonly engines: Map<string, AnyEngine>;

  constructor(
    @Inject(DATABASE_ENGINES) engines: AnyEngine[],
    @Inject(DNS_LOOKUP) private readonly lookup: Lookup,
    @Inject(HELPER_RPC) private readonly helper: HelperRpc,
    private readonly secrets: DatabaseSecretsService,
    private readonly pools: DatabasePoolsService,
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

  private wrongModel(engine: AnyEngine): BadRequestException {
    const what: Record<AnyEngine['model'], string> = {
      relational: 'a SQL database',
      'key-value': 'a key-value store',
      document: 'a document database',
      search: 'a search engine',
      'time-series': 'a time-series database',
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

  /** Resolves and checks the host now (on save), so a refused address is said up front. */
  async checkHost(
    connection: Pick<
      SavedConnection,
      'engine' | 'socket' | 'host' | 'allowPrivate'
    >,
  ): Promise<{ local: boolean }> {
    if (connection.engine === 'sqlite' || connection.socket !== '')
      return { local: true };
    try {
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
  ): Promise<ConnectionTarget> {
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
    if (connection.engine === 'sqlite' || connection.socket !== '') return base;
    // Resolved on every open, and the checked address is what the driver
    // connects to: a name can't be re-pointed at an internal address
    // between the check and the connection.
    const resolved = await resolveDatabaseHost(
      connection.host,
      connection.allowPrivate,
      this.lookup,
    );
    return { ...base, host: resolved.address, servername: resolved.servername };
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
        async () => {
          const target = await this.target(connection, database);
          secrets = [target.password];
          return engine.open(target);
        },
        (pool) =>
          work({
            engine,
            pool,
            ctx: { ticket: session.helperTicket },
            database,
          }),
      );
    } catch (error) {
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

  /** Same as run, for a connection that isn't saved yet (Test connection). */
  async runUnsaved<T>(
    session: RequestSession,
    connection: SavedConnection,
    work: (scope: ModelScope<AnyEngine>) => Promise<T>,
  ): Promise<T> {
    const engine = this.anyEngine(connection.engine);
    let password = '';
    let pool: unknown;
    try {
      const target = await this.target(connection, connection.database);
      password = target.password;
      pool = await engine.open(target);
      return await work({
        engine,
        pool,
        ctx: { ticket: session.helperTicket },
        database: connection.database,
      });
    } catch (error) {
      throw this.toHttp(error, [password]);
    } finally {
      if (pool !== undefined) await engine.close(pool).catch(() => undefined);
    }
  }

  toHttp(error: unknown, secrets: readonly string[]): HttpException {
    if (error instanceof HttpException) return error;
    if (error instanceof HelperRpcError) return toHttpException(error);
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
