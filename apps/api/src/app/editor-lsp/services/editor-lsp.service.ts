import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type {
  LspSendResult,
  LspStartResult,
  LspStopResult,
} from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  HELPER_RPC_CONNECT,
  type HelperRpc,
  type HelperRpcConnect,
} from '../../../common/helper/helper-rpc.interface';
import { PANEL_CONFIG } from '../../../config/panel-config.module';
import type { PanelConfig } from '../../../config/panel-config.validation';
import {
  LSP_MAX_STREAMS,
  LSP_POLL_HEADROOM_MS,
  LSP_POLL_MS,
} from '../editor-lsp.constants';

/**
 * Starts, feeds and stops the project's own language servers through the
 * helper, which runs them as the folder's owner. Each running server gets
 * its own helper connection for its messages: typing must not wait behind
 * another page's slow request on the shared one.
 */
@Injectable()
export class EditorLspService implements OnModuleDestroy {
  private readonly senders = new Map<string, HelperRpc>();

  constructor(
    @Inject(HELPER_RPC) private readonly helper: HelperRpc,
    @Inject(HELPER_RPC_CONNECT) private readonly connect: HelperRpcConnect,
    @Inject(PANEL_CONFIG) private readonly config: PanelConfig,
  ) {}

  onModuleDestroy(): void {
    for (const sender of this.senders.values()) sender.close();
    this.senders.clear();
  }

  async start(
    ticket: string,
    dir: string,
    server: 'typescript' | 'eslint',
  ): Promise<LspStartResult> {
    try {
      return await this.helper.call('lsp.start', { dir, server }, ticket);
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }

  async send(
    ticket: string,
    id: string,
    messages: string[],
  ): Promise<LspSendResult> {
    try {
      return await this.sender(id).call('lsp.send', { id, messages }, ticket);
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }

  async stop(ticket: string, id: string): Promise<LspStopResult> {
    this.dropSender(id);
    try {
      return await this.helper.call('lsp.stop', { id }, ticket);
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }

  /** A fresh helper connection for one stream's long poll. */
  openConnection(): HelperRpc {
    return this.connect();
  }

  /** How long each poll waits, under the helper connection's timeout. */
  pollMs(): number {
    return Math.max(
      0,
      Math.min(LSP_POLL_MS, this.config.helper.timeout_ms - LSP_POLL_HEADROOM_MS),
    );
  }

  /** Forgets a stopped server's connection. */
  dropSender(id: string): void {
    this.senders.get(id)?.close();
    this.senders.delete(id);
  }

  private sender(id: string): HelperRpc {
    let sender = this.senders.get(id);
    if (!sender) {
      // Bounded: a server whose stop never came (a crashed tab) shouldn't
      // keep a connection forever. The oldest goes first; it reconnects
      // by itself if it is still in use.
      if (this.senders.size >= LSP_MAX_STREAMS) {
        const oldest = this.senders.keys().next().value;
        if (oldest !== undefined) this.dropSender(oldest);
      }
      sender = this.connect();
      this.senders.set(id, sender);
    }
    return sender;
  }
}
