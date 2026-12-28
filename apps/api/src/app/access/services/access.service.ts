import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { AuditListParams, AuditListResult } from '@panel/protocol';
import type { RequestSession } from '../../../common/auth/request-session';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import {
  buildAllowlist,
  isAllowed,
  LiveAllowlist,
} from '../../../config/ip-allowlist';
import { LiveRootLogin } from '../../../config/live-root-login';
import { SessionsService } from '../../auth/services/sessions.service';
import type { AuditQueryDto } from '../dtos/access.dto';

/** The account auth.allow_root is about. */
const ROOT_USER = 'root';

export interface RootLoginView {
  /** auth.allow_root in force. */
  allowRoot: boolean;
  /** Root's open panel sessions: turning root login off ends them. */
  rootSessions: number;
}

export interface RootLoginChange {
  allowRoot: boolean;
  /** How many of root's sessions the change ended. */
  endedSessions: number;
}

export interface AllowlistView {
  entries: readonly string[];
  /** The caller's address as the panel sees it (after trust_proxy). */
  yourIp: string;
}

/**
 * Settings › Access (who may reach the panel) and the audit log. Both are
 * the helper's: it owns the config file and writes the audit trail.
 */
@Injectable()
export class AccessService {
  constructor(
    @Inject(HELPER_RPC) private readonly helper: HelperRpc,
    private readonly allowlist: LiveAllowlist,
    private readonly root: LiveRootLogin,
    private readonly sessions: SessionsService,
  ) {}

  rootLogin(): RootLoginView {
    return {
      allowRoot: this.root.allowed,
      rootSessions: this.sessions.countActiveFor(ROOT_USER),
    };
  }

  /**
   * The helper refuses "off" unless another admin can log in, rewrites
   * allow_root and ends root's tickets; then the live copy swaps and root's
   * stored sessions go, so a root caller is logged out on its next request.
   */
  async setRootLogin(
    session: RequestSession,
    allow: boolean,
  ): Promise<RootLoginChange> {
    let result: { allowRoot: boolean; endedSessions: number };
    try {
      result = await this.helper.call(
        'access.rootLogin',
        { allow },
        session.helperTicket,
      );
    } catch (error: unknown) {
      throw toHttpException(error);
    }
    this.root.set(result.allowRoot);
    const endedRows = result.allowRoot
      ? 0
      : this.sessions.endAllFor(ROOT_USER);
    return {
      allowRoot: result.allowRoot,
      endedSessions: Math.max(result.endedSessions, endedRows),
    };
  }

  view(remoteIp: string): AllowlistView {
    return { entries: this.allowlist.entries, yourIp: remoteIp };
  }

  /**
   * Checked here first for a clear 400, then again by the helper, which
   * writes the file; the in-memory list only changes once that worked.
   */
  async setAllowlist(
    session: RequestSession,
    entries: string[],
    remoteIp: string,
  ): Promise<AllowlistView> {
    const trimmed = entries.map((e) => e.trim()).filter((e) => e !== '');
    try {
      const list = buildAllowlist(trimmed);
      if (trimmed.length > 0 && !isAllowed(list, remoteIp)) {
        throw new HttpException(
          {
            message: `Your address ${remoteIp} isn't in the list; saving it would lock you out. Add it, or a range that holds it.`,
            code: ErrorCodes.VALIDATION_ERROR,
          },
          HttpStatus.BAD_REQUEST,
        );
      }
    } catch (error: unknown) {
      if (error instanceof HttpException) throw error;
      throw new HttpException(
        {
          message: `${error instanceof Error ? error.message : 'invalid entry'}. Use an IP address (203.0.113.7) or a range (10.0.0.0/8).`,
          code: ErrorCodes.VALIDATION_ERROR,
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    let saved: string[];
    try {
      ({ entries: saved } = await this.helper.call(
        'access.allowlistSet',
        { entries: trimmed, remoteIp },
        session.helperTicket,
      ));
    } catch (error: unknown) {
      throw toHttpException(error);
    }
    this.allowlist.set(saved);
    return this.view(remoteIp);
  }

  async audit(
    session: RequestSession,
    query: AuditQueryDto,
  ): Promise<AuditListResult> {
    const params: AuditListParams = {
      limit: query.limit,
      offset: query.offset,
    };
    if (query.action) params.action = query.action;
    if (query.user) params.user = query.user;
    if (query.ok !== undefined) params.ok = query.ok;
    try {
      return await this.helper.call('audit.list', params, session.helperTicket);
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }
}
