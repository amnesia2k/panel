import { Inject, Injectable, Logger } from '@nestjs/common';
import type { RequestSession } from '../../../common/auth/request-session';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import type { SavedConnection } from '../domain/connection';

/** The audit log keeps at most this much of a statement (the helper's own cap). */
const MAX_DETAIL = 4000;

/**
 * Writes database changes into the panel's audit log, through the
 * helper (audit.record), which takes the user from the session's ticket.
 *
 * "Check before, record after": requireWriteAccess has already asked the
 * helper (auth.session) before anything runs, so a change never runs
 * while the helper is down. Recording happens after, with the real row
 * count. If that one call fails, the change has happened and the page
 * says so; the failure goes to journald loudly instead. Refusing to
 * report a change that already committed would only hide it.
 */
@Injectable()
export class DatabaseAuditService {
  private readonly logger = new Logger(DatabaseAuditService.name);

  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  async record(
    session: RequestSession,
    action: 'databases.change' | 'databases.query' | 'databases.queryEnd',
    connection: SavedConnection,
    where: string,
    /** Already redacted: literals replaced by ?, never a value. */
    statement: string,
    rows: number | null,
  ): Promise<void> {
    const target = `${connection.name} (${connection.engine})${where ? ` › ${where}` : ''}`;
    try {
      await this.helper.call(
        'audit.record',
        {
          action,
          target: target.slice(0, 500),
          detail: statement.slice(0, MAX_DETAIL),
          ...(rows === null ? {} : { rows: Math.max(0, rows) }),
        },
        session.helperTicket,
      );
    } catch (error) {
      this.logger.error(
        `Couldn't write a database change to the audit log (${session.username} on "${connection.name}"): ${error instanceof Error ? error.message : 'error'}. Statement: ${statement}`,
      );
    }
  }
}
