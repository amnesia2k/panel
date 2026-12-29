import { Inject, Injectable } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import type { DatabaseProbe } from '../../alerts/providers/database-probe.interface';
import { LOCAL_SERVER_ID } from '../../monitoring/monitoring.constants';
import {
  DATABASES_REPOSITORY,
  type DatabasesRepository,
} from '../repositories/databases.repository';
import { healthCapabilities } from './database-health.service';
import { DatabaseRunnerService } from './database-runner.service';

/**
 * The alert checker runs with nobody logged in. Network databases need no
 * helper call, so an empty ticket is enough; SQLite files go through the
 * helper as a logged-in user and are left out (a file can't be "down").
 */
const SYSTEM_SESSION: RequestSession = {
  idHash: '',
  username: 'panel-alerts',
  role: 'viewer',
  helperTicket: '',
  csrfToken: '',
  expiresAt: new Date(0),
};

/**
 * Tries saved connections for the "database unreachable" alert
 * (PLAN.md 5.9.7): a fresh login and a version query, closed straight
 * after, so watching a database holds no connection open between tries.
 */
@Injectable()
export class SavedDatabaseProbe implements DatabaseProbe {
  constructor(
    @Inject(DATABASES_REPOSITORY) private readonly repo: DatabasesRepository,
    private readonly runner: DatabaseRunnerService,
  ) {}

  list(): { id: string; name: string }[] {
    return this.repo
      .listConnections(LOCAL_SERVER_ID)
      .filter((c) => this.watched(c.engine))
      .map((c) => ({ id: c.id, name: c.name }));
  }

  async isUp(id: string, timeoutMs: number): Promise<boolean> {
    const connection = this.repo.findConnection(id);
    if (!connection || !this.watched(connection.engine)) return false;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref();
    });
    const attempt = this.runner
      .runUnsaved(SYSTEM_SESSION, connection, ({ engine, pool, ctx }) =>
        engine.version(pool, ctx),
      )
      .then(
        () => true,
        () => false,
      );
    try {
      return await Promise.race([attempt, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Engines with health support that are reached over the network: every
   * one with an overview (PostgreSQL, MySQL, MariaDB, Redis, Valkey,
   * MongoDB, Memcached), so an engine added later joins with its health
   * methods. SQLite is a file, not a server that can stop answering.
   */
  private watched(engine: string): boolean {
    if (engine === 'sqlite') return false;
    const adapter = this.runner
      .allEngines()
      .find((candidate) => candidate.id === engine);
    return adapter !== undefined && healthCapabilities(adapter).overview;
  }
}
