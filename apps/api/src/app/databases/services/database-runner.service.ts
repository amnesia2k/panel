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
import { RowsQueryError } from '../domain/rows-query';
import { ChangeGuardError, ChangeRefusedError } from '../engines/data-change';
import {
  DATABASE_ENGINES,
  type CallContext,
  type ConnectionTarget,
  type DatabaseEngine,
} from '../engines/database-engine';
import { DatabasePoolsService } from './database-pools.service';
import {
  DatabaseSecretsService,
  SecretsKeyError,
} from './database-secrets.service';

/** DI token for the DNS lookup the network guard uses (tests pass a fake). */
export const DNS_LOOKUP = Symbol('DNS_LOOKUP');

/** A Unix socket a database listens on; nowhere else on the disk. */
const SOCKET_PATH = /^\/(?:run|var\/run|tmp)\/[A-Za-z0-9._/-]+$/;

export interface RunScope {
  engine: DatabaseEngine;
  pool: unknown;
  ctx: CallContext;
  /** The database the request works in (asked for, or the connection's own). */
  database: string;
}

/**
 * Everything between a saved connection and a running query: the network
 * guard, decrypting the password, the pool, and turning every failure into
 * an error the page can show without a secret in it.
 */
@Injectable()
export class DatabaseRunnerService {
  private readonly engines: Map<string, DatabaseEngine>;

  constructor(
    @Inject(DATABASE_ENGINES) engines: DatabaseEngine[],
    @Inject(DNS_LOOKUP) private readonly lookup: Lookup,
    @Inject(HELPER_RPC) private readonly helper: HelperRpc,
    private readonly secrets: DatabaseSecretsService,
    private readonly pools: DatabasePoolsService,
  ) {
    this.engines = new Map(engines.map((engine) => [engine.id, engine]));
  }

  engine(id: string): DatabaseEngine {
    const engine = this.engines.get(id);
    if (!engine)
      throw new BadRequestException(
        `The panel can't open ${id} databases yet.`,
      );
    return engine;
  }

  allEngines(): DatabaseEngine[] {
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
  async run<T>(
    session: RequestSession,
    connection: SavedConnection,
    requestedDatabase: string | undefined,
    work: (scope: RunScope) => Promise<T>,
  ): Promise<T> {
    const engine = this.engine(connection.engine);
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
    work: (scope: RunScope) => Promise<T>,
  ): Promise<T> {
    const engine = this.engine(connection.engine);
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
    if (error instanceof RowsQueryError)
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
        {
          message: 'Confirm your password to run statements that change data.',
          code: ErrorCodes.REAUTH_REQUIRED,
        },
        HttpStatus.FORBIDDEN,
      );
    }
  }
}
