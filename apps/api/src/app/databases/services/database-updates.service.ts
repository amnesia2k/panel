import { Inject, Injectable } from '@nestjs/common';
import type { DatabasesUpdatesResult } from '@panel/protocol';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import { onThisServer, type SavedConnection } from '../domain/connection';
import type { EngineUpdate } from '../engines/health';

/**
 * apt's package lists only change on `apt update` (daily at most on a
 * server with unattended upgrades), while the Overview refreshes every
 * 30 s: one answer is kept this long.
 */
export const UPDATES_CACHE_MS = 10 * 60_000;

/**
 * "A newer minor version is available" on the Overview tab (PLAN.md
 * 5.9.7), for engines a panel recipe installed on this server. The helper
 * asks apt (databases.updates); a remote database, a container, or an
 * engine the panel didn't install gets null. Containers from the
 * database-container recipe are pinned by digest, so their updates are
 * a recipe change, not a check here.
 */
@Injectable()
export class DatabaseUpdatesService {
  private cached: { at: number; result: DatabasesUpdatesResult } | null = null;

  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  async forConnection(
    session: RequestSession,
    connection: SavedConnection,
  ): Promise<EngineUpdate | null> {
    if (connection.engine === 'sqlite' || !onThisServer(connection))
      return null;
    const result = await this.updates(session);
    // MySQL and MariaDB connections may name either engine; the helper
    // names the one the package carries.
    const found = result.updates.find((u) => u.engine === connection.engine);
    if (!found) return null;
    return {
      package: found.package,
      installed: found.installed,
      candidate: found.candidate,
      sameMajor: found.sameMajor,
    };
  }

  private async updates(
    session: RequestSession,
  ): Promise<DatabasesUpdatesResult> {
    const now = Date.now();
    if (this.cached && now - this.cached.at < UPDATES_CACHE_MS)
      return this.cached.result;
    try {
      const result = await this.helper.call(
        'databases.updates',
        {},
        session.helperTicket,
      );
      this.cached = { at: now, result };
      return result;
    } catch {
      // The check is a hint on the page: a helper that can't answer
      // means no hint, never a failed Overview.
      return { updates: [] };
    }
  }
}
