import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import { HISTORY_KEEP_PER_ACCOUNT } from '../databases.constants';
import { confirmName, requireConfirm } from '../domain/confirm';
import { classifyRedisCommand } from '../domain/destructive';
import { redactCommand } from '../domain/redis-command-gate';
import {
  ChangeRefusedError,
  type ChangePreview,
  type KeyChange,
} from '../engines/data-change';
import type {
  KvDatabase,
  KvReply,
  KvScanResult,
  KvValue,
} from '../engines/key-value-engine';
import { splitCommandLine } from '../engines/key-value-engine';
import type {
  KvChangeDto,
  KvCommandDto,
  KvScanDto,
  KvValueDto,
} from '../dtos/databases.dto';
import {
  DATABASES_REPOSITORY,
  type DatabasesRepository,
} from '../repositories/databases.repository';
import { DatabaseAuditService } from './database-audit.service';
import type { AppliedChange } from './database-changes.service';
import { DatabaseConnectionsService } from './database-connections.service';
import { DatabaseRunnerService } from './database-runner.service';

export interface KvCommandRun {
  reply: KvReply;
  durationMs: number;
  /** Ran as a command that may write. */
  wrote: boolean;
}

function required<T>(value: T | undefined, what: string): T {
  if (value === undefined)
    throw new ChangeRefusedError(`This change needs ${what}.`);
  return value;
}

/** The change a request names, with the fields its kind needs. */
export function keyChangeFrom(dto: KvChangeDto): KeyChange {
  const database = dto.database;
  const ref = () => required(dto.ref, 'the key');
  const value = () => required(dto.cellValue, 'a value');
  switch (dto.kind) {
    case 'key.set':
      return {
        database,
        kind: dto.kind,
        ref: ref(),
        value: value(),
        ttl: dto.ttl ?? 'keep',
      };
    case 'key.expire': {
      const ttl = required(dto.ttl, 'an expiry');
      if (ttl === 'keep') throw new ChangeRefusedError('Choose an expiry.');
      return { database, kind: dto.kind, ref: ref(), ttl };
    }
    case 'key.rename':
      return {
        database,
        kind: dto.kind,
        ref: ref(),
        newRef: required(dto.newRef, 'the new name'),
      };
    case 'key.delete':
      return { database, kind: dto.kind, refs: required(dto.refs, 'the keys') };
    case 'key.hashSet':
      return {
        database,
        kind: dto.kind,
        ref: ref(),
        field: required(dto.field, 'the field'),
        value: value(),
      };
    case 'key.hashDelete':
      return {
        database,
        kind: dto.kind,
        ref: ref(),
        fields: required(dto.fields, 'the fields'),
      };
    case 'key.listPush':
      return {
        database,
        kind: dto.kind,
        ref: ref(),
        value: value(),
        end: dto.end ?? 'tail',
      };
    case 'key.listSet':
      return {
        database,
        kind: dto.kind,
        ref: ref(),
        index: required(dto.index, 'the position'),
        value: value(),
      };
    case 'key.setAdd':
    case 'key.setRemove':
    case 'key.zsetRemove':
      return {
        database,
        kind: dto.kind,
        ref: ref(),
        members: required(dto.cellValues, 'the members'),
      };
    case 'key.zsetAdd':
      return {
        database,
        kind: dto.kind,
        ref: ref(),
        member: value(),
        score: required(dto.score, 'a score'),
      };
  }
}

/**
 * Key-value stores (Redis, Valkey, Memcached): databases, keys a page at a
 * time, one key's value, the console, and changes from the Browse tab.
 * Everything reads unless an admin with a fresh password writes on a
 * read-write connection; every write goes to the audit log.
 */
@Injectable()
export class DatabaseKeyValueService {
  constructor(
    @Inject(DATABASES_REPOSITORY) private readonly repo: DatabasesRepository,
    private readonly connections: DatabaseConnectionsService,
    private readonly runner: DatabaseRunnerService,
    private readonly audit: DatabaseAuditService,
  ) {}

  /** The exact command a change will run. Built without the server. */
  previewChange(
    _session: RequestSession,
    id: string,
    dto: KvChangeDto,
  ): ChangePreview {
    const connection = this.connections.find(id);
    try {
      const engine = this.runner.keyValueEngine(connection.engine);
      const { statement, destructive, reason } = engine.previewChange(
        keyChangeFrom(dto),
      );
      return { statement, destructive, ...(reason ? { reason } : {}) };
    } catch (error) {
      throw this.runner.toHttp(error, []);
    }
  }

  /**
   * Makes a change: admin, read-write connection and a fresh password
   * first ("check before"), the typed name when destructive, then the
   * audit log with the command's shape ("record after").
   */
  async applyChange(
    session: RequestSession,
    id: string,
    dto: KvChangeDto,
  ): Promise<AppliedChange> {
    const connection = this.connections.find(id);
    await this.runner.requireWriteAccess(session, connection);
    let change: KeyChange;
    let preview;
    try {
      change = keyChangeFrom(dto);
      preview = this.runner
        .keyValueEngine(connection.engine)
        .previewChange(change);
    } catch (error) {
      throw this.runner.toHttp(error, []);
    }
    requireConfirm(
      preview,
      dto.confirm,
      confirmName(connection, String(dto.database)),
    );
    const { rowsChanged } = await this.runner.runKeyValue(
      session,
      connection,
      String(dto.database),
      ({ engine, pool, ctx }) =>
        engine.applyChange(pool, ctx, change, connection.statementTimeoutMs),
    );
    await this.audit.record(
      session,
      'databases.change',
      connection,
      `db${dto.database}`,
      preview.audited,
      rowsChanged,
    );
    return { rowsChanged, statement: preview.statement };
  }

  databases(session: RequestSession, id: string): Promise<KvDatabase[]> {
    const connection = this.connections.find(id);
    return this.runner.runKeyValue(
      session,
      connection,
      undefined,
      ({ engine, pool, ctx }) => engine.databases(pool, ctx),
    );
  }

  scan(
    session: RequestSession,
    id: string,
    dto: KvScanDto,
  ): Promise<KvScanResult> {
    const connection = this.connections.find(id);
    return this.runner.runKeyValue(
      session,
      connection,
      String(dto.database),
      ({ engine, pool, ctx }) =>
        engine.scan(pool, ctx, {
          database: dto.database,
          pattern: dto.pattern ?? '',
          type: dto.type ?? '',
          cursor: dto.cursor ?? '',
        }),
    );
  }

  value(
    session: RequestSession,
    id: string,
    dto: KvValueDto,
  ): Promise<KvValue> {
    const connection = this.connections.find(id);
    return this.runner.runKeyValue(
      session,
      connection,
      String(dto.database),
      ({ engine, pool, ctx }) =>
        engine.value(pool, ctx, {
          database: dto.database,
          ref: dto.ref,
          cursor: dto.cursor ?? '',
        }),
    );
  }

  async command(
    session: RequestSession,
    id: string,
    dto: KvCommandDto,
  ): Promise<KvCommandRun> {
    const connection = this.connections.find(id);
    let args: string[];
    try {
      args = splitCommandLine(dto.command);
    } catch (error) {
      throw new BadRequestException((error as Error).message);
    }
    if (args.length === 0)
      throw new BadRequestException('Type a command, such as GET mykey.');
    const write = dto.allowWrites === true;
    if (write) {
      await this.runner.requireWriteAccess(session, connection);
      requireConfirm(
        classifyRedisCommand(args),
        dto.confirm,
        confirmName(connection, String(dto.database)),
      );
    }
    const started = Date.now();
    const reply = await this.runner.runKeyValue(
      session,
      connection,
      String(dto.database),
      ({ engine, pool, ctx }) =>
        engine.command(pool, ctx, {
          database: dto.database,
          args,
          readOnly: !write,
          timeoutMs: connection.statementTimeoutMs,
        }),
    );
    const durationMs = Date.now() - started;
    const redacted = redactCommand(args);
    this.repo.addHistory(
      {
        connectionId: connection.id,
        account: session.username,
        statement: redacted,
        durationMs,
        rowCount: Array.isArray(reply) ? reply.length : 1,
        createdAt: Date.now(),
      },
      HISTORY_KEEP_PER_ACCOUNT,
    );
    if (write) {
      await this.audit.record(
        session,
        'databases.query',
        connection,
        `db${dto.database}`,
        redacted,
        typeof reply === 'number' ? reply : null,
      );
    }
    return { reply, durationMs, wrote: write };
  }
}
