import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import type { DatabaseEngine } from '../engines/database-engine';
import type {
  EndQueryMode,
  EngineActivity,
  EngineOverview,
  EngineUsers,
} from '../engines/health';
import { DatabaseConnectionsService } from './database-connections.service';
import { DatabaseRunnerService } from './database-runner.service';

/** Which health tabs a connection's engine fills, for the page. */
export interface HealthCapabilities {
  overview: boolean;
  activity: boolean;
  endQuery: boolean;
  users: boolean;
}

export function healthCapabilities(engine: DatabaseEngine): HealthCapabilities {
  return {
    overview: typeof engine.overview === 'function',
    activity: typeof engine.activity === 'function',
    endQuery: typeof engine.endQuery === 'function',
    users: typeof engine.users === 'function',
  };
}

/**
 * Health and administration of a connection (Phase 7.4, PLAN.md 5.9.7).
 * The overview is for anyone who may open the connection. Running
 * statements and the account list are for admins: another app's statement
 * can carry its data in plain text. Ending a query needs an admin and a
 * fresh password, on read-only connections too: it changes no data, but
 * it interrupts someone's work on a live server.
 */
@Injectable()
export class DatabaseHealthService {
  private readonly logger = new Logger(DatabaseHealthService.name);

  constructor(
    private readonly connections: DatabaseConnectionsService,
    private readonly runner: DatabaseRunnerService,
  ) {}

  capabilities(id: string): HealthCapabilities {
    const connection = this.connections.find(id);
    return healthCapabilities(this.runner.engine(connection.engine));
  }

  async overview(session: RequestSession, id: string): Promise<EngineOverview> {
    const connection = this.connections.find(id);
    return await this.runner.run(
      session,
      connection,
      undefined,
      ({ engine, pool, ctx }) => {
        if (!engine.overview) throw this.missing(engine, 'an overview');
        return engine.overview(pool, ctx);
      },
    );
  }

  async activity(session: RequestSession, id: string): Promise<EngineActivity> {
    this.requireAdmin(
      session,
      "Only admins can see other sessions' statements.",
    );
    const connection = this.connections.find(id);
    return await this.runner.run(
      session,
      connection,
      undefined,
      ({ engine, pool, ctx }) => {
        if (!engine.activity)
          throw this.missing(engine, 'running queries to list');
        return engine.activity(pool, ctx);
      },
    );
  }

  async users(session: RequestSession, id: string): Promise<EngineUsers> {
    this.requireAdmin(session, 'Only admins can list database accounts.');
    const connection = this.connections.find(id);
    return await this.runner.run(
      session,
      connection,
      undefined,
      ({ engine, pool, ctx }) => {
        if (!engine.users) throw this.missing(engine, 'accounts to list');
        return engine.users(pool, ctx);
      },
    );
  }

  async endQuery(
    session: RequestSession,
    id: string,
    target: string,
    mode: EndQueryMode,
  ): Promise<{ ended: boolean }> {
    this.requireAdmin(session, "Only admins can stop other sessions' queries.");
    const connection = this.connections.find(id);
    const engine = this.runner.engine(connection.engine);
    if (!engine.endQuery) throw this.missing(engine, 'queries to stop');
    await this.runner.requireFreshPassword(
      session,
      "Confirm your password to stop another session's query.",
    );
    const ended = await this.runner.run(
      session,
      connection,
      undefined,
      ({ pool, ctx }) =>
        engine.endQuery
          ? engine.endQuery(pool, ctx, target, mode)
          : Promise.resolve(false),
    );
    // Journald keeps who stopped what until database actions reach the
    // helper's audit log (audit.record, Phase 7.3).
    this.logger.log(
      `${session.username} ${mode === 'terminate' ? 'ended the session' : 'cancelled the query'} ${target} on "${connection.name}" (${connection.engine}): ${ended ? 'done' : 'it had already finished'}`,
    );
    return { ended };
  }

  private requireAdmin(session: RequestSession, message: string): void {
    if (session.role !== 'admin') throw new ForbiddenException(message);
  }

  private missing(engine: DatabaseEngine, what: string): BadRequestException {
    return new BadRequestException(`${engine.label} has no ${what}.`);
  }
}
