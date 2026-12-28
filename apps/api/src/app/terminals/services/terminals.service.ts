import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import type {
  TerminalInfo,
  TerminalOpenParams,
  TerminalSettings,
  TerminalStatusResult,
} from '@panel/protocol';
import type { RequestSession } from '../../../common/auth/request-session';
import { ErrorCodes } from '../../../common/exceptions/error-codes.enum';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import { StreamTickets, type StreamGrant } from '../domain/stream-tickets';
import type { OpenTerminalDto } from '../dtos/terminals.dto';
import {
  STREAM_TICKET_MAX,
  STREAM_TICKET_TTL_MS,
} from '../terminals.constants';

/** GET /terminals: whether this person may, and what this login has open. */
export interface TerminalsOverview {
  status: TerminalStatusResult;
  terminals: TerminalInfo[];
}

/** POST /terminals: the new terminal, the key to reattach it, a stream ticket. */
export interface OpenedTerminal {
  terminal: TerminalInfo;
  resumeKey: string;
  ticket: string;
  notice?: string;
}

/**
 * The browser terminal's REST side. The helper does everything that
 * matters (who may, the PTY, the shell, the caps, the audit); this asks it
 * and hands out one-time tickets for the stream socket
 * (TerminalsGateway), which can't carry the CSRF header itself.
 */
@Injectable()
export class TerminalsService {
  private readonly tickets = new StreamTickets(
    STREAM_TICKET_TTL_MS,
    STREAM_TICKET_MAX,
  );

  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  async overview(session: RequestSession): Promise<TerminalsOverview> {
    try {
      const [status, list] = await Promise.all([
        this.helper.call('terminal.status', {}, session.helperTicket),
        this.helper.call('terminal.list', {}, session.helperTicket),
      ]);
      return { status, terminals: list.terminals };
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }

  /**
   * Opens a shell. The helper needs the password within the last 5
   * minutes (1006) and, with two-step login, a code (1010) unless one was
   * given in the last 5 minutes.
   */
  async open(
    session: RequestSession,
    dto: OpenTerminalDto,
    remoteIp: string,
  ): Promise<OpenedTerminal> {
    const params: TerminalOpenParams = {
      mode: dto.mode,
      cols: dto.cols,
      rows: dto.rows,
      remoteIp,
    };
    if (dto.dir !== undefined) params.dir = dto.dir;
    if (dto.home !== undefined) params.home = dto.home;
    if (dto.totpCode !== undefined) params.totpCode = dto.totpCode;
    let opened;
    try {
      opened = await this.helper.call(
        'terminal.open',
        params,
        session.helperTicket,
      );
    } catch (error: unknown) {
      throw toHttpException(error);
    }
    const ticket = this.tickets.issue({
      sessionIdHash: session.idHash,
      terminalId: opened.terminal.id,
      resumeKey: opened.resumeKey,
    });
    return {
      terminal: opened.terminal,
      resumeKey: opened.resumeKey,
      ticket,
      ...(opened.notice ? { notice: opened.notice } : {}),
    };
  }

  /**
   * A stream ticket for a terminal this login still has. The resume key is
   * checked by the helper when the socket attaches; a 404 here tells the
   * page to forget a terminal that has ended.
   */
  async attach(
    session: RequestSession,
    id: string,
    resumeKey: string,
  ): Promise<{ ticket: string }> {
    let terminals: TerminalInfo[];
    try {
      ({ terminals } = await this.helper.call(
        'terminal.list',
        {},
        session.helperTicket,
      ));
    } catch (error: unknown) {
      throw toHttpException(error);
    }
    if (!terminals.some((t) => t.id === id)) {
      throw new HttpException(
        {
          message: 'That terminal has ended.',
          code: ErrorCodes.RESOURCE_NOT_FOUND,
        },
        HttpStatus.NOT_FOUND,
      );
    }
    const ticket = this.tickets.issue({
      sessionIdHash: session.idHash,
      terminalId: id,
      resumeKey,
    });
    return { ticket };
  }

  async close(
    session: RequestSession,
    id: string,
  ): Promise<{ closed: boolean }> {
    try {
      return await this.helper.call(
        'terminal.close',
        { id },
        session.helperTicket,
      );
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }

  async settings(session: RequestSession): Promise<TerminalSettings> {
    try {
      return await this.helper.call(
        'terminal.settings',
        {},
        session.helperTicket,
      );
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }

  /** Needs the password within 5 minutes: turning a shell on is a big change. */
  async saveSettings(
    session: RequestSession,
    settings: TerminalSettings,
  ): Promise<TerminalSettings> {
    try {
      return await this.helper.call(
        'terminal.settingsSet',
        settings,
        session.helperTicket,
      );
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }

  /** Spends a stream ticket (TerminalsGateway's handshake). */
  consumeTicket(
    ticket: string,
    sessionIdHash: string,
    terminalId: string,
  ): StreamGrant | undefined {
    return this.tickets.consume(ticket, sessionIdHash, terminalId);
  }

  /** Whether a terminal is still this login's (to tell "ended" from "taken over"). */
  async isOpen(helperTicket: string, id: string): Promise<boolean> {
    const { terminals } = await this.helper.call(
      'terminal.list',
      {},
      helperTicket,
    );
    return terminals.some((t) => t.id === id);
  }

  /** Passes a new size on; a failure only means the terminal just ended. */
  async resize(
    helperTicket: string,
    id: string,
    cols: number,
    rows: number,
  ): Promise<void> {
    await this.helper.call('terminal.resize', { id, cols, rows }, helperTicket);
  }
}
