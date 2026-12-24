import { Inject, Injectable } from '@nestjs/common';
import type {
  AppsControlResult,
  AppsEnvGetResult,
  AppsHookResult,
  AppsInspectResult,
  AppsListResult,
  AppsLogsResult,
  AppsAccountsResult,
  AppsOthersResult,
  AppsWebhookResult,
  GitAccessResult,
  GitHostKeyResult,
  GitKeyParams,
  GitKeyResult,
  SystemPortsResult,
} from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import type {
  GitAccessDto,
  GitHostKeyDto,
  GitKeyDto,
  InspectAppDto,
} from '../dtos/apps.dto';

/** What a webhook request carried, for the helper to check. */
export interface WebhookDelivery {
  body: string;
  signature?: string;
  token?: string;
}

/**
 * Apps and their Git access. The helper does the work as the app's own
 * account and checks every role; deploying and deleting are the app and
 * app-remove recipes, run as setup jobs.
 */
@Injectable()
export class AppsService {
  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  list(ticket: string): Promise<AppsListResult> {
    return this.call(() => this.helper.call('apps.list', {}, ticket));
  }

  /** Apps the panel didn't deploy: read-only, found by the helper. */
  accounts(ticket: string): Promise<AppsAccountsResult> {
    return this.call(() => this.helper.call('apps.accounts', {}, ticket));
  }

  others(ticket: string): Promise<AppsOthersResult> {
    return this.call(() => this.helper.call('apps.others', {}, ticket));
  }

  ports(ticket: string): Promise<SystemPortsResult> {
    return this.call(() => this.helper.call('system.ports', {}, ticket));
  }

  hostKey(ticket: string, dto: GitHostKeyDto): Promise<GitHostKeyResult> {
    return this.call(() =>
      this.helper.call('git.hostKey', { repo: dto.repo, user: dto.user }, ticket),
    );
  }

  /** Makes the app's deploy key (kept if it exists) and trusts the host. */
  key(ticket: string, dto: GitKeyDto): Promise<GitKeyResult> {
    return this.call(() =>
      this.helper.call(
        'git.key',
        {
          app: dto.app,
          user: dto.user,
          repo: dto.repo,
          // The DTO caps the list at the schema's maxItems (8).
          trust: dto.trust as GitKeyParams['trust'],
        },
        ticket,
      ),
    );
  }

  access(ticket: string, dto: GitAccessDto): Promise<GitAccessResult> {
    return this.call(() =>
      this.helper.call(
        'git.access',
        { app: dto.app, user: dto.user, repo: dto.repo, token: dto.token },
        ticket,
      ),
    );
  }

  inspect(ticket: string, dto: InspectAppDto): Promise<AppsInspectResult> {
    return this.call(() =>
      this.helper.call(
        'apps.inspect',
        {
          app: dto.app,
          user: dto.user,
          repo: dto.repo,
          branch: dto.branch,
          token: dto.token,
        },
        ticket,
      ),
    );
  }

  logs(ticket: string, name: string, lines: number): Promise<AppsLogsResult> {
    return this.call(() =>
      this.helper.call('apps.logs', { name, lines }, ticket),
    );
  }

  control(
    ticket: string,
    name: string,
    action: 'start' | 'stop' | 'restart',
  ): Promise<AppsControlResult> {
    return this.call(() =>
      this.helper.call('apps.control', { name, action }, ticket),
    );
  }

  /** Needs a fresh password (the helper answers 1006 otherwise). */
  env(ticket: string, name: string): Promise<AppsEnvGetResult> {
    return this.call(() => this.helper.call('apps.envGet', { name }, ticket));
  }

  async saveEnv(ticket: string, name: string, content: string): Promise<void> {
    await this.call(() =>
      this.helper.call('apps.envSet', { name, content }, ticket),
    );
  }

  hook(
    ticket: string,
    name: string,
    action: 'show' | 'create' | 'delete',
  ): Promise<AppsHookResult> {
    return this.call(() =>
      this.helper.call('apps.hook', { name, action }, ticket),
    );
  }

  /** Public: the helper checks the delivery's signature or token. */
  webhook(name: string, delivery: WebhookDelivery): Promise<AppsWebhookResult> {
    return this.call(() =>
      this.helper.call('apps.webhook', {
        name,
        body: delivery.body,
        signature: delivery.signature,
        token: delivery.token,
      }),
    );
  }

  private async call<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error: unknown) {
      throw toHttpException(error);
    }
  }
}
