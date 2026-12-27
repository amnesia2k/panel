import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import { HISTORY_KEEP_PER_ACCOUNT } from '../databases.constants';
import { redactCommand } from '../domain/redis-command-gate';
import type {
  KvDatabase,
  KvReply,
  KvScanResult,
  KvValue,
} from '../engines/key-value-engine';
import { splitCommandLine } from '../engines/key-value-engine';
import type {
  KvCommandDto,
  KvScanDto,
  KvValueDto,
} from '../dtos/databases.dto';
import {
  DATABASES_REPOSITORY,
  type DatabasesRepository,
} from '../repositories/databases.repository';
import { DatabaseConnectionsService } from './database-connections.service';
import { DatabaseRunnerService } from './database-runner.service';

export interface KvCommandRun {
  reply: KvReply;
  durationMs: number;
  /** Ran as a command that may write. */
  wrote: boolean;
}

/**
 * Key-value stores (Redis, Valkey, Memcached): databases, keys a page at a
 * time, one key's value, and the console. Everything reads unless an
 * admin with a fresh password writes on a read-write connection.
 */
@Injectable()
export class DatabaseKeyValueService {
  private readonly logger = new Logger(DatabaseKeyValueService.name);

  constructor(
    @Inject(DATABASES_REPOSITORY) private readonly repo: DatabasesRepository,
    private readonly connections: DatabaseConnectionsService,
    private readonly runner: DatabaseRunnerService,
  ) {}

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
    if (write) await this.runner.requireWriteAccess(session, connection);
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
      // The audit log entry (helper audit.record) comes with editing in
      // 7.3; until then journald keeps who ran what, values left out.
      this.logger.log(
        `${session.username} ran a command that may change data on "${connection.name}" (${connection.engine}): ${redacted}`,
      );
    }
    return { reply, durationMs, wrote: write };
  }
}
