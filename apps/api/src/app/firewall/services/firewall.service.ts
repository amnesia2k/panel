import { Inject, Injectable } from '@nestjs/common';
import type {
  FirewallRuleAddParams,
  FirewallRulesChangeResult,
  FirewallRulesResult,
} from '@panel/protocol';
import { toHttpException } from '../../../common/helper/helper-error.mapper';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import type { AddFirewallRuleDto } from '../dtos/firewall.dto';

/**
 * UFW through the helper, which refuses to delete the last rule letting
 * SSH in or to deny SSH's port, and asks for the password first (1006).
 */
@Injectable()
export class FirewallService {
  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  rules(ticket: string): Promise<FirewallRulesResult> {
    return this.call(() => this.helper.call('firewall.rules', {}, ticket));
  }

  add(ticket: string, dto: AddFirewallRuleDto): Promise<FirewallRulesChangeResult> {
    const params: FirewallRuleAddParams = {
      action: dto.action,
      port: dto.port,
      proto: dto.proto,
    };
    if (dto.from) params.from = dto.from;
    return this.call(() => this.helper.call('firewall.ruleAdd', params, ticket));
  }

  remove(ticket: string, number: number): Promise<FirewallRulesChangeResult> {
    return this.call(() =>
      this.helper.call('firewall.ruleDelete', { number }, ticket),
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
