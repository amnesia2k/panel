import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import type { DatabaseEngine } from '../engines/database-engine';
import {
  type AnyEngine,
  isGraph,
  isRelational,
} from '../engines/engine-models';
import type {
  EndQueryMode,
  EngineActivity,
  EngineOverview,
  EngineUsers,
} from '../engines/health';
import { DatabaseAuditService } from './database-audit.service';
import { DatabaseConnectionsService } from './database-connections.service';
import { DatabaseRunnerService } from './database-runner.service';

/** Which health tabs a connection's engine fills, for the page. */
export interface HealthCapabilities {
  overview: boolean;
  activity: boolean;
  endQuery: boolean;
  users: boolean;
}

const NO_HEALTH: HealthCapabilities = {
  overview: false,
  activity: false,
  endQuery: false,
  users: false,
};

/**
 * Only relational adapters have health methods so far; key-value and
 * document adapters get all-false until theirs implement engines/health.ts.
 */
export function healthCapabilities(engine: AnyEngine): HealthCapabilities {
  // A graph engine (Neo4j) has an overview only.
  if (isGraph(engine))
    return { ...NO_HEALTH, overview: typeof engine.overview === 'function' };
  if (!isRelational(engine)) return NO_HEALTH;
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
  constructor(
    private readonly connections: DatabaseConnectionsService,
    private readonly runner: DatabaseRunnerService,
    private readonly audit: DatabaseAuditService,
  ) {}

  capabilities(id: string): HealthCapabilities {
    const connection = this.connections.find(id);
    return healthCapabilities(this.runner.anyEngine(connection.engine));
  }

  async overview(session: RequestSession, id: string): Promise<EngineOverview> {
    const connection = this.connections.find(id);
    return await this.runner.runAny(
      session,
      connection,
      ({ engine, pool, ctx }) => {
        if (
          (!isRelational(engine) && !isGraph(engine)) ||
          !engine.overview
        )
          throw new BadRequestException(`${engine.label} has no overview.`);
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
    const any = this.runner.anyEngine(connection.engine);
    if (!healthCapabilities(any).endQuery)
      throw new BadRequestException(`${any.label} has no queries to stop.`);
    const engine = this.runner.engine(connection.engine);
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
    // Recorded after, like every database change: the helper's audit log
    // names who stopped which session (the statement itself isn't kept,
    // it may hold another app's data).
    await this.audit.record(
      session,
      'databases.queryEnd',
      connection,
      '',
      `${mode === 'terminate' ? 'end session' : 'cancel query'} ${target}${ended ? '' : ' (it had already finished)'}`,
      null,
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
