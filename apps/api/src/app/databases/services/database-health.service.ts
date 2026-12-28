import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import type { AnyEngine } from '../engines/engine-models';
import type {
  EndQueryMode,
  EngineActivity,
  EngineUsers,
  OverviewResponse,
} from '../engines/health';
import { DatabaseAuditService } from './database-audit.service';
import { DatabaseConnectionsService } from './database-connections.service';
import { DatabaseRunnerService } from './database-runner.service';
import { DatabaseUpdatesService } from './database-updates.service';

/** Which health tabs a connection's engine fills, for the page. */
export interface HealthCapabilities {
  overview: boolean;
  activity: boolean;
  endQuery: boolean;
  /** How a running query can be stopped (empty when it can't). */
  endModes: EndQueryMode[];
  users: boolean;
}

const BOTH_MODES: readonly EndQueryMode[] = ['cancel', 'terminate'];

/**
 * Every data model may fill the health methods (database-engine.ts
 * HealthMethods); a tab shows only for the ones its adapter has.
 */
export function healthCapabilities(engine: AnyEngine): HealthCapabilities {
  const endQuery = typeof engine.endQuery === 'function';
  return {
    overview: typeof engine.overview === 'function',
    activity: typeof engine.activity === 'function',
    endQuery,
    endModes: endQuery ? [...(engine.endModes ?? BOTH_MODES)] : [],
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
    private readonly updates: DatabaseUpdatesService,
  ) {}

  capabilities(id: string): HealthCapabilities {
    const connection = this.connections.find(id);
    return healthCapabilities(this.runner.anyEngine(connection.engine));
  }

  async overview(
    session: RequestSession,
    id: string,
  ): Promise<OverviewResponse> {
    const connection = this.connections.find(id);
    const [overview, update] = await Promise.all([
      this.runner.runAny(session, connection, ({ engine, pool, ctx }) => {
        if (!engine.overview) throw this.missing(engine, 'an overview');
        return engine.overview(pool, ctx);
      }),
      this.updates.forConnection(session, connection),
    ]);
    return { ...overview, update };
  }

  async activity(session: RequestSession, id: string): Promise<EngineActivity> {
    this.requireAdmin(
      session,
      "Only admins can see other sessions' statements.",
    );
    const connection = this.connections.find(id);
    return await this.runner.runAny(
      session,
      connection,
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
    return await this.runner.runAny(
      session,
      connection,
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
    const engine = this.runner.anyEngine(connection.engine);
    const can = healthCapabilities(engine);
    if (!can.endQuery)
      throw new BadRequestException(`${engine.label} has no queries to stop.`);
    if (!can.endModes.includes(mode))
      throw new BadRequestException(
        mode === 'cancel'
          ? `${engine.label} can't stop just the command: end the session instead.`
          : `${engine.label} can't end a session from here: cancel the operation instead.`,
      );
    await this.runner.requireFreshPassword(
      session,
      "Confirm your password to stop another session's query.",
    );
    const ended = await this.runner.runAny(
      session,
      connection,
      ({ engine: adapter, pool, ctx }) =>
        adapter.endQuery
          ? adapter.endQuery(pool, ctx, target, mode)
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

  private missing(engine: AnyEngine, what: string): BadRequestException {
    return new BadRequestException(`${engine.label} has no ${what}.`);
  }
}
