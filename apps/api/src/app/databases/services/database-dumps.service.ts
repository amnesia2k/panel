import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  StreamableFile,
} from '@nestjs/common';
import { Readable } from 'node:stream';
import type { DatabaseDumpEngine } from '@panel/protocol';
import type { RequestSession } from '../../../common/auth/request-session';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  HELPER_RPC_CONNECT,
  type HelperRpc,
  type HelperRpcConnect,
} from '../../../common/helper/helper-rpc.interface';
import { onThisServer, type SavedConnection } from '../domain/connection';
import { DatabaseConnectionsService } from './database-connections.service';

/** How long a started dump may wait for its download. */
const DOWNLOAD_WINDOW_MS = 10 * 60_000;
/** Between reads while the helper is still writing the dump. */
const POLL_MS = 500;

interface StartedDump {
  username: string;
  filename: string;
  startedAt: number;
}

export interface DumpStarted {
  dumpId: string;
  filename: string;
}

/** Engines the helper dumps, from a saved connection's engine. */
const DUMPED: ReadonlySet<string> = new Set<DatabaseDumpEngine>([
  'postgresql',
  'mysql',
  'mariadb',
  'mongodb',
  'redis',
  'valkey',
]);

/** The engine the helper dumps for a saved connection on this server, or null. */
export function dumpEngine(
  connection: SavedConnection,
): DatabaseDumpEngine | null {
  if (connection.engine === 'sqlite') return 'sqlite';
  // Memcached is a cache with nothing to keep. MongoDB, Redis and Valkey
  // dump only where they let a local client in (the helper checks).
  if (!DUMPED.has(connection.engine) || !onThisServer(connection)) return null;
  return connection.engine as DatabaseDumpEngine;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One-off dumps of this server's databases (Phase 7.3), streamed to the
 * browser as a .gz download (SQL text, a mongodump archive, or a Redis
 * RDB snapshot).
 *
 * The helper runs the dump tool as the database's admin (or the SQLite
 * file's owner) into a root-only file, and the API reads it back in
 * parts. Starting one needs a fresh password, since a dump holds every
 * row; the download is a plain GET so the browser streams it to disk
 * instead of holding gigabytes in memory.
 */
@Injectable()
export class DatabaseDumpsService {
  private readonly logger = new Logger(DatabaseDumpsService.name);
  private readonly started = new Map<string, StartedDump>();

  constructor(
    @Inject(HELPER_RPC) private readonly helper: HelperRpc,
    @Inject(HELPER_RPC_CONNECT) private readonly connect: HelperRpcConnect,
    private readonly connections: DatabaseConnectionsService,
  ) {}

  async start(
    session: RequestSession,
    id: string,
    database: string | undefined,
  ): Promise<DumpStarted> {
    const connection = this.connections.find(id);
    const engine = dumpEngine(connection);
    if (!engine) {
      throw new BadRequestException(
        "Dumps are for this server's databases. For a database elsewhere, use its own backup tool or the provider's snapshots.",
      );
    }
    let result: DumpStarted;
    try {
      result = await this.helper.call(
        'databases.dumpStart',
        engine === 'sqlite'
          ? { engine, path: connection.sqlitePath }
          : engine === 'redis' || engine === 'valkey'
            ? // An RDB snapshot holds every logical database at once.
              { engine }
            : { engine, database: database || connection.database },
        session.helperTicket,
      );
    } catch (error) {
      throw toHttpException(error);
    }
    const now = Date.now();
    for (const [dumpId, dump] of this.started) {
      if (now - dump.startedAt > DOWNLOAD_WINDOW_MS)
        this.started.delete(dumpId);
    }
    this.started.set(result.dumpId, {
      username: session.username,
      filename: result.filename,
      startedAt: now,
    });
    return result;
  }

  /**
   * Streams the dump while the helper writes it. A separate helper
   * connection, so a long download doesn't queue every other page's
   * calls behind its reads.
   */
  download(session: RequestSession, dumpId: string): StreamableFile {
    const dump = this.started.get(dumpId);
    if (!dump || dump.username !== session.username) {
      throw new NotFoundException('That dump is gone. Start it again.');
    }
    this.started.delete(dumpId);
    const helper = this.connect();
    const ticket = session.helperTicket;
    const logger = this.logger;

    async function* chunks(): AsyncGenerator<Buffer> {
      let offset = 0;
      let finished = false;
      try {
        for (;;) {
          const part = await helper.call(
            'databases.dumpRead',
            { dumpId, offset },
            ticket,
          );
          if (part.error) throw new Error(part.error);
          if (part.data) {
            const bytes = Buffer.from(part.data, 'base64');
            offset += bytes.length;
            yield bytes;
            continue;
          }
          if (part.done) {
            finished = true;
            return;
          }
          await sleep(POLL_MS);
        }
      } finally {
        // A closed tab or a failed read: drop the dump (and stop it).
        if (!finished) {
          await helper
            .call('databases.dumpDelete', { dumpId }, ticket)
            .catch(() => undefined);
        }
        helper.close();
      }
    }

    const stream = Readable.from(chunks());
    stream.on('error', (error) => {
      logger.warn(`A database dump stopped part way: ${error.message}`);
    });
    return new StreamableFile(stream, {
      type: 'application/gzip',
      disposition: `attachment; filename="${dump.filename.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
    });
  }
}
