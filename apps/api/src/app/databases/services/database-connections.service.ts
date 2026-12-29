import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type {
  DatabasesAccessPreviewResult,
  DiscoveredDatabase,
} from '@panel/protocol';
import { randomUUID } from 'node:crypto';
import { isAbsolute } from 'node:path';
import type { RequestSession } from '../../../common/auth/request-session';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import { LOCAL_SERVER_ID } from '../../monitoring/monitoring.constants';
import {
  DEFAULT_STATEMENT_TIMEOUT_MS,
  isSupportedEngine,
  MAX_STATEMENT_TIMEOUT_MS,
  MIN_STATEMENT_TIMEOUT_MS,
  type SupportedEngine,
} from '../databases.constants';
import { isTunnelled, type SavedConnection } from '../domain/connection';
import { DEFAULT_SSH_PORT, SshTunnelError } from '../domain/ssh-tunnel';
import {
  ConnectionStringError,
  parseConnectionString,
} from '../domain/connection-string';
import { toDiscoveredView, type DiscoveredView } from '../domain/discovered';
import type { DataModel, EngineCapabilities } from '../engines/database-engine';
import type {
  AccessQueryDto,
  CreateAccessDto,
  SaveConnectionDto,
} from '../dtos/databases.dto';
import {
  DATABASES_REPOSITORY,
  type DatabasesRepository,
} from '../repositories/databases.repository';
import { DatabasePoolsService } from './database-pools.service';
import { DatabaseRunnerService } from './database-runner.service';
import { DatabaseSecretsService } from './database-secrets.service';
import {
  DatabaseTunnelsService,
  type TunnelReport,
} from './database-tunnels.service';

/** A saved connection's SSH tunnel as the browser sees it: never the key. */
export interface TunnelView {
  host: string;
  port: number;
  user: string;
  hasKey: boolean;
  hasPassphrase: boolean;
  /** The pinned fingerprint of the jump host's key. */
  hostKey: string;
}

type TunnelFields = Required<
  Pick<
    SavedConnection,
    | 'sshHost'
    | 'sshPort'
    | 'sshUser'
    | 'sshKeyCiphertext'
    | 'sshPassphraseCiphertext'
    | 'sshHostKey'
  >
>;

const NO_TUNNEL: TunnelFields = {
  sshHost: '',
  sshPort: 0,
  sshUser: '',
  sshKeyCiphertext: '',
  sshPassphraseCiphertext: '',
  sshHostKey: '',
};

/** A Unix account name on the jump host (useradd's rule, a little wider). */
const SSH_USER = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;

/** A saved connection as the browser sees it: never the password. */
export interface ConnectionView {
  id: string;
  name: string;
  engine: SupportedEngine;
  engineLabel: string;
  /** Which screens open it: relational, key-value or document. */
  model: DataModel;
  host: string;
  port: number;
  socket: string;
  database: string;
  username: string;
  tlsMode: SavedConnection['tlsMode'];
  hasCaCert: boolean;
  hasPassword: boolean;
  readOnly: boolean;
  allowPrivate: boolean;
  sqlitePath: string;
  statementTimeoutMs: number;
  /** MongoDB: where the login is checked; '' for the default. */
  authSource: string;
  /** This server (a socket, loopback or a SQLite file); never one reached through a tunnel. */
  local: boolean;
  /** Reached through a jump host; null for a direct connection. */
  ssh: TunnelView | null;
  capabilities: EngineCapabilities;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface EngineView {
  id: SupportedEngine;
  label: string;
  model: DataModel;
  defaultPort: number;
  capabilities: EngineCapabilities;
}

export interface DatabasesOverview {
  canManage: boolean;
  engines: EngineView[];
  connections: ConnectionView[];
  /** Databases found on this server (admins only: finding them reads /proc). */
  discovered: DiscoveredView[];
  /** Why the list of this server's databases is missing, if it is. */
  discoverError: string | null;
}

export interface TestResult {
  ok: boolean;
  version: string;
  durationMs: number;
  /** When ok is false: what failed, in words (and its numeric code). */
  message: string;
  code: number | null;
  /**
   * The jump host's key fingerprint as seen during this test ('' without
   * a tunnel): the admin checks it and saves it, or, when the error says
   * the key changed, sees the new one.
   */
  sshHostKey: string;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/** Engines reached over HTTP, which take a plain http(s):// URL as their connection string. */
const HTTP_ENGINES: ReadonlySet<string> = new Set([
  'clickhouse',
  'elasticsearch',
  'opensearch',
  'couchdb',
  'influxdb',
]);
/** A URL without a port uses its scheme's. */
const HTTPS_PORT = 443;
const HTTP_PORT = 80;

/** The database a new access-account connection opens first. */
const ACCESS_DEFAULT_DATABASE: Partial<Record<SupportedEngine, string>> = {
  postgresql: 'postgres',
  redis: '0',
  valkey: '0',
};

/** Names a SQLite file by its own name: /srv/shop/data/app.db → app.db. */
function baseName(path: string): string {
  return path.split('/').filter(Boolean).pop() ?? path;
}

/**
 * Saved connections, this server's databases, and the panel's own access
 * account. Saving, editing and deleting are for admins (the controller
 * says so); viewers may use saved connections read-only.
 */
@Injectable()
export class DatabaseConnectionsService {
  constructor(
    @Inject(DATABASES_REPOSITORY) private readonly repo: DatabasesRepository,
    @Inject(HELPER_RPC) private readonly helper: HelperRpc,
    private readonly runner: DatabaseRunnerService,
    private readonly secrets: DatabaseSecretsService,
    private readonly pools: DatabasePoolsService,
    // Defaulted so a test that builds the service by hand needn't pass it.
    private readonly tunnels: DatabaseTunnelsService = new DatabaseTunnelsService(),
  ) {}

  toView(connection: SavedConnection): ConnectionView {
    const engine = this.runner.anyEngine(connection.engine);
    return {
      id: connection.id,
      name: connection.name,
      engine: connection.engine,
      engineLabel: engine.label,
      model: engine.model,
      host: connection.host,
      port: connection.port,
      socket: connection.socket,
      database: connection.database,
      username: connection.username,
      tlsMode: connection.tlsMode,
      hasCaCert: connection.caCert !== '',
      hasPassword: connection.secretCiphertext !== '',
      readOnly: connection.readOnly,
      allowPrivate: connection.allowPrivate,
      sqlitePath: connection.sqlitePath,
      statementTimeoutMs: connection.statementTimeoutMs,
      authSource: connection.authSource,
      // 127.0.0.1 through a tunnel is the jump host's own database.
      local:
        !isTunnelled(connection) &&
        (connection.engine === 'sqlite' ||
          connection.socket !== '' ||
          LOOPBACK.has(connection.host)),
      ssh: isTunnelled(connection)
        ? {
            host: connection.sshHost ?? '',
            port: connection.sshPort || DEFAULT_SSH_PORT,
            user: connection.sshUser ?? '',
            hasKey: (connection.sshKeyCiphertext ?? '') !== '',
            hasPassphrase: (connection.sshPassphraseCiphertext ?? '') !== '',
            hostKey: connection.sshHostKey ?? '',
          }
        : null,
      capabilities: engine.capabilities,
      createdBy: connection.createdBy,
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
    };
  }

  find(id: string): SavedConnection {
    const connection = this.repo.findConnection(id);
    if (!connection)
      throw new NotFoundException(
        'That connection is gone. It may have been deleted.',
      );
    return connection;
  }

  get(id: string): ConnectionView {
    return this.toView(this.find(id));
  }

  async overview(session: RequestSession): Promise<DatabasesOverview> {
    const connections = this.repo.listConnections(LOCAL_SERVER_ID);
    const canManage = session.role === 'admin';
    let discovered: DiscoveredDatabase[] = [];
    let discoverError: string | null = null;
    if (canManage) {
      try {
        discovered = (
          await this.helper.call('databases.discover', {}, session.helperTicket)
        ).databases;
      } catch (error) {
        discoverError = toHttpException(error).message;
      }
    }
    return {
      canManage,
      engines: this.runner.allEngines().map((engine) => ({
        id: engine.id,
        label: engine.label,
        model: engine.model,
        defaultPort: engine.defaultPort,
        capabilities: engine.capabilities,
      })),
      connections: connections.map((c) => this.toView(c)),
      discovered: discovered.map((found) =>
        toDiscoveredView(found, connections),
      ),
      discoverError,
    };
  }

  /**
   * Turns the form (or a pasted connection string) into a connection,
   * checked: a socket path a database would use, an absolute SQLite path,
   * a host the network guard allows.
   */
  private async build(
    session: RequestSession,
    dto: SaveConnectionDto,
    existing?: SavedConnection,
    mode: 'save' | 'test' = 'save',
  ): Promise<SavedConnection> {
    const fields = { ...dto };
    if (dto.connectionString) {
      let parsed;
      try {
        parsed = parseConnectionString(dto.connectionString);
      } catch (error) {
        throw new BadRequestException(
          error instanceof ConnectionStringError
            ? error.message
            : "The connection string couldn't be read.",
        );
      }
      // http(s):// names no engine: it fits any engine that speaks HTTP.
      const web = parsed.engine === 'http' && HTTP_ENGINES.has(dto.engine);
      const sameFamily =
        web ||
        parsed.engine === dto.engine ||
        (parsed.engine === 'mysql' && dto.engine === 'mariadb') ||
        (parsed.engine === 'mariadb' && dto.engine === 'mysql') ||
        (parsed.engine === 'redis' && dto.engine === 'valkey');
      if (
        dto.connectionString.trim().toLowerCase().startsWith('mongodb+srv:')
      ) {
        throw new BadRequestException(
          "mongodb+srv:// strings name a DNS record the panel would have to follow to hosts it hasn't checked. Paste the standard mongodb:// string instead (Atlas shows it under Connect › Drivers, older driver versions).",
        );
      }
      if (!sameFamily || (!web && !isSupportedEngine(parsed.engine))) {
        throw new BadRequestException(
          `That is a ${parsed.engine} connection string, not ${dto.engine}.`,
        );
      }
      fields.host = parsed.host;
      fields.port = parsed.port ?? undefined;
      fields.database = parsed.database || parsed.options.database || '';
      if (web) {
        // A URL's scheme says whether it is encrypted, and its default port.
        const https = /^https:/i.test(dto.connectionString.trim());
        parsed.tls ??= https ? 'verify' : 'disable';
        fields.port = parsed.port ?? (https ? HTTPS_PORT : HTTP_PORT);
      }
      fields.username = parsed.username;
      if (parsed.password !== '') fields.password = parsed.password;
      if (parsed.tls) fields.tlsMode = parsed.tls;
      if (parsed.options.authSource)
        fields.authSource = parsed.options.authSource;
      fields.socket = '';
    }

    const engine = this.runner.anyEngine(dto.engine);
    const now = Date.now();
    const socket = (fields.socket ?? existing?.socket ?? '').trim();
    const host = (fields.host ?? existing?.host ?? '').trim();
    const sqlitePath = (fields.sqlitePath ?? existing?.sqlitePath ?? '').trim();
    let secretCiphertext = existing?.secretCiphertext ?? '';
    if (fields.clearPassword) secretCiphertext = '';
    if (fields.password !== undefined && fields.password !== '') {
      secretCiphertext = this.secrets.encrypt(fields.password);
    }

    const connection: SavedConnection = {
      id: existing?.id ?? randomUUID(),
      serverId: LOCAL_SERVER_ID,
      name: dto.name.trim(),
      engine: dto.engine,
      host: dto.engine === 'sqlite' || socket !== '' ? '' : host,
      port:
        dto.engine === 'sqlite'
          ? 0
          : (fields.port ?? existing?.port ?? 0) ||
            (socket === '' ? engine.defaultPort : 0),
      socket: dto.engine === 'sqlite' ? '' : socket,
      database: (fields.database ?? existing?.database ?? '').trim(),
      username: (fields.username ?? existing?.username ?? '').trim(),
      tlsMode:
        fields.tlsMode ??
        existing?.tlsMode ??
        (LOOPBACK.has(host) || socket !== '' ? 'disable' : 'verify'),
      caCert: fields.caCert ?? existing?.caCert ?? '',
      readOnly: fields.readOnly ?? existing?.readOnly ?? true,
      allowPrivate: fields.allowPrivate ?? existing?.allowPrivate ?? false,
      sqlitePath: dto.engine === 'sqlite' ? sqlitePath : '',
      statementTimeoutMs: Math.min(
        MAX_STATEMENT_TIMEOUT_MS,
        Math.max(
          MIN_STATEMENT_TIMEOUT_MS,
          fields.statementTimeoutMs ??
            existing?.statementTimeoutMs ??
            DEFAULT_STATEMENT_TIMEOUT_MS,
        ),
      ),
      authSource:
        dto.engine === 'mongodb'
          ? (fields.authSource ?? existing?.authSource ?? '').trim()
          : '',
      secretCiphertext,
      ...(await this.tunnelFields(dto, socket, existing, mode)),
      createdBy: existing?.createdBy ?? session.username,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    if (connection.engine === 'sqlite') {
      if (
        !isAbsolute(connection.sqlitePath) ||
        !connection.sqlitePath.startsWith('/')
      ) {
        throw new BadRequestException(
          'Give the SQLite file as a full path, such as /srv/app/data/app.db.',
        );
      }
    } else if (connection.socket === '' && connection.host === '') {
      throw new BadRequestException(
        'Enter a host, or paste a connection string.',
      );
    }
    this.runner.checkSocket(connection.socket);
    await this.runner.checkHost(connection);
    return connection;
  }

  /**
   * The SSH tunnel's fields: the key and passphrase encrypted like the
   * password, and the jump host's fingerprint pinned. Saving needs a
   * fingerprint the admin confirmed after a Test (a new key is never
   * trusted on sight); a test may go without, and reports the one it saw.
   * Changing the jump host or its port drops the old fingerprint.
   */
  private async tunnelFields(
    dto: SaveConnectionDto,
    socket: string,
    existing: SavedConnection | undefined,
    mode: 'save' | 'test',
  ): Promise<TunnelFields> {
    if (dto.clearSsh) return NO_TUNNEL;
    const sshHost = (dto.sshHost ?? existing?.sshHost ?? '').trim();
    if (sshHost === '') return NO_TUNNEL;
    if (dto.engine === 'sqlite')
      throw new BadRequestException(
        'A SQLite file is on this server; it needs no tunnel.',
      );
    if (socket !== '')
      throw new BadRequestException(
        'A socket is on this server. Through a jump host, give the database host and port as the jump host reaches them.',
      );
    const sshPort = dto.sshPort || existing?.sshPort || DEFAULT_SSH_PORT;
    const sshUser = (dto.sshUser ?? existing?.sshUser ?? '').trim();
    if (!SSH_USER.test(sshUser))
      throw new BadRequestException(
        'Enter the account the panel logs in to the jump host as, such as panel-tunnel.',
      );

    let sshKeyCiphertext = existing?.sshKeyCiphertext ?? '';
    let sshPassphraseCiphertext = existing?.sshPassphraseCiphertext ?? '';
    if (dto.sshPrivateKey) {
      const passphrase = dto.sshPassphrase ?? '';
      await this.checkKey(dto.sshPrivateKey, passphrase);
      // ssh2 wants the key's final newline, which a paste often loses.
      sshKeyCiphertext = this.secrets.encrypt(`${dto.sshPrivateKey.trim()}\n`);
      sshPassphraseCiphertext = this.secrets.encrypt(passphrase);
    } else if (dto.sshPassphrase && sshKeyCiphertext !== '') {
      await this.checkKey(
        this.secrets.decrypt(sshKeyCiphertext),
        dto.sshPassphrase,
      );
      sshPassphraseCiphertext = this.secrets.encrypt(dto.sshPassphrase);
    }
    if (sshKeyCiphertext === '')
      throw new BadRequestException(
        'Paste the private key the panel logs in to the jump host with.',
      );

    const sameJump =
      existing !== undefined &&
      existing.sshHost === sshHost &&
      (existing.sshPort || DEFAULT_SSH_PORT) === sshPort;
    const sshHostKey =
      dto.sshHostKey || (sameJump ? (existing.sshHostKey ?? '') : '');
    if (mode === 'save' && sshHostKey === '')
      throw new BadRequestException(
        "Press Test first, check the jump host's key fingerprint, and confirm it. The panel pins it, so a changed key is refused.",
      );
    return {
      sshHost,
      sshPort,
      sshUser,
      sshKeyCiphertext,
      sshPassphraseCiphertext,
      sshHostKey,
    };
  }

  private async checkKey(
    privateKey: string,
    passphrase: string,
  ): Promise<void> {
    try {
      await this.tunnels.checkPrivateKey(privateKey, passphrase);
    } catch (error) {
      if (error instanceof SshTunnelError)
        throw new BadRequestException(error.message);
      throw error;
    }
  }

  async create(
    session: RequestSession,
    dto: SaveConnectionDto,
  ): Promise<ConnectionView> {
    const connection = await this.build(session, dto);
    this.repo.saveConnection(connection);
    return this.toView(connection);
  }

  async update(
    session: RequestSession,
    id: string,
    dto: SaveConnectionDto,
  ): Promise<ConnectionView> {
    const existing = this.find(id);
    const connection = await this.build(session, dto, existing);
    this.repo.saveConnection(connection);
    await this.pools.closeConnection(id);
    return this.toView(connection);
  }

  async remove(id: string): Promise<{ id: string }> {
    this.find(id);
    await this.pools.closeConnection(id);
    this.repo.deleteConnection(id);
    return { id };
  }

  /** Tries a connection without saving it. A failure is an answer here, not an error. */
  async test(
    session: RequestSession,
    dto: SaveConnectionDto,
    existingId?: string,
  ): Promise<TestResult> {
    const existing = existingId ? this.find(existingId) : undefined;
    const started = Date.now();
    const report: TunnelReport = {};
    try {
      const connection = await this.build(session, dto, existing, 'test');
      const version = await this.runner.runUnsaved(
        session,
        connection,
        ({ engine, pool, ctx }) => engine.version(pool, ctx),
        report,
      );
      return {
        ok: true,
        version,
        durationMs: Date.now() - started,
        message: '',
        code: null,
        sshHostKey: report.hostKey ?? '',
      };
    } catch (error) {
      const http = this.runner.toHttp(
        error,
        [dto.password, dto.sshPassphrase].filter(
          (secret): secret is string => !!secret,
        ),
      );
      const body = http.getResponse();
      const code =
        typeof body === 'object' &&
        body !== null &&
        typeof (body as { code?: unknown }).code === 'number'
          ? (body as { code: number }).code
          : null;
      return {
        ok: false,
        version: '',
        durationMs: Date.now() - started,
        message: http.message,
        code,
        sshHostKey: report.hostKey ?? '',
      };
    }
  }

  /** Tests a saved connection as it is. */
  async testSaved(session: RequestSession, id: string): Promise<TestResult> {
    const connection = this.find(id);
    const started = Date.now();
    try {
      const version = await this.runner.runAny(
        session,
        connection,
        ({ engine, pool, ctx }) => engine.version(pool, ctx),
      );
      return {
        ok: true,
        version,
        durationMs: Date.now() - started,
        message: '',
        code: null,
        sshHostKey: connection.sshHostKey ?? '',
      };
    } catch (error) {
      const http = this.runner.toHttp(error, []);
      const body = http.getResponse() as {
        code?: unknown;
        details?: { seenHostKey?: unknown };
      };
      return {
        ok: false,
        version: '',
        durationMs: Date.now() - started,
        message: http.message,
        code: typeof body?.code === 'number' ? body.code : null,
        sshHostKey:
          typeof body?.details?.seenHostKey === 'string'
            ? body.details.seenHostKey
            : '',
      };
    }
  }

  async accessPreview(
    session: RequestSession,
    dto: AccessQueryDto,
  ): Promise<DatabasesAccessPreviewResult> {
    try {
      return await this.helper.call(
        'databases.accessPreview',
        { engine: dto.engine, mode: dto.mode },
        session.helperTicket,
      );
    } catch (error) {
      throw toHttpException(error);
    }
  }

  /**
   * Has the helper create (or reset) the panel's own login on this
   * server's database, and saves it as a connection. The password goes
   * from the helper straight into the encrypted column: nobody sees it.
   * accessCreate and accessDrop are destructive helper methods, so the
   * helper itself asks for the password again (1006) when it is older than
   * 5 minutes; the page retries after the password dialog.
   *
   * Grants cover the databases that exist now: one created later needs
   * the access made again (which also resets the password).
   */
  async createAccess(
    session: RequestSession,
    dto: CreateAccessDto,
  ): Promise<ConnectionView> {
    let result;
    try {
      // An administrator login typed for this call (MongoDB, Redis with a
      // password) goes to the helper and nowhere else: not saved, not logged.
      result = await this.helper.call(
        'databases.accessCreate',
        {
          engine: dto.engine,
          mode: dto.mode,
          ...(dto.adminPassword
            ? {
                adminUser: dto.adminUser ?? '',
                adminPassword: dto.adminPassword,
              }
            : {}),
        },
        session.helperTicket,
      );
    } catch (error) {
      throw toHttpException(error);
    }
    const socket = result.socket;
    const host = socket !== '' ? '' : result.host || '127.0.0.1';
    if (socket === '' && !LOOPBACK.has(host)) {
      throw new BadRequestException(
        'The helper gave an address that is not this server; nothing was saved.',
      );
    }
    this.runner.checkSocket(socket);
    const label = this.runner.anyEngine(dto.engine).label;
    const existing = this.repo
      .listConnections(LOCAL_SERVER_ID)
      .find(
        (c) =>
          c.engine === dto.engine &&
          c.username === result.user &&
          !isTunnelled(c) &&
          (c.socket !== '' || LOOPBACK.has(c.host)),
      );
    const now = Date.now();
    const connection: SavedConnection = {
      id: existing?.id ?? randomUUID(),
      serverId: LOCAL_SERVER_ID,
      name:
        existing?.name ??
        `${label} on this server (${dto.mode === 'read' ? 'read-only' : 'read-write'})`,
      engine: dto.engine,
      host,
      port: result.port,
      socket,
      database: existing?.database ?? ACCESS_DEFAULT_DATABASE[dto.engine] ?? '',
      username: result.user,
      tlsMode: 'disable',
      caCert: '',
      readOnly: dto.mode === 'read',
      allowPrivate: false,
      sqlitePath: '',
      statementTimeoutMs:
        existing?.statementTimeoutMs ?? DEFAULT_STATEMENT_TIMEOUT_MS,
      // The helper creates MongoDB's access account in admin.
      authSource: dto.engine === 'mongodb' ? 'admin' : '',
      secretCiphertext: this.secrets.encrypt(result.password),
      createdBy: existing?.createdBy ?? session.username,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.repo.saveConnection(connection);
    if (existing) await this.pools.closeConnection(existing.id);
    return this.toView(connection);
  }

  /** Drops the panel's login and forgets the connections that used it. */
  async dropAccess(
    session: RequestSession,
    dto: AccessQueryDto,
  ): Promise<{ dropped: boolean; removed: string[] }> {
    let preview: DatabasesAccessPreviewResult;
    let dropped: boolean;
    try {
      preview = await this.helper.call(
        'databases.accessPreview',
        { engine: dto.engine, mode: dto.mode },
        session.helperTicket,
      );
      dropped = (
        await this.helper.call(
          'databases.accessDrop',
          { engine: dto.engine, mode: dto.mode },
          session.helperTicket,
        )
      ).dropped;
    } catch (error) {
      throw toHttpException(error);
    }
    const removed: string[] = [];
    for (const c of this.repo.listConnections(LOCAL_SERVER_ID)) {
      if (
        c.engine === dto.engine &&
        c.username === preview.user &&
        !isTunnelled(c) &&
        (c.socket !== '' || LOOPBACK.has(c.host))
      ) {
        await this.pools.closeConnection(c.id);
        this.repo.deleteConnection(c.id);
        removed.push(c.id);
      }
    }
    return { dropped, removed };
  }

  /** Opens a SQLite file the helper found, read-only, as a saved connection. */
  async openSqlite(
    session: RequestSession,
    path: string,
  ): Promise<ConnectionView> {
    const existing = this.repo
      .listConnections(LOCAL_SERVER_ID)
      .find((c) => c.engine === 'sqlite' && c.sqlitePath === path);
    if (existing) return this.toView(existing);
    return this.create(session, {
      name: baseName(path),
      engine: 'sqlite',
      sqlitePath: path,
      readOnly: true,
    });
  }
}
