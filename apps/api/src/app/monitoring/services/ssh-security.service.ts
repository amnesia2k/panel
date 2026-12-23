import { Inject, Injectable } from '@nestjs/common';
import type { SecuritySshResult } from '@panel/protocol';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';
import { SSH_SECURITY_CACHE_MS } from '../monitoring.constants';

/**
 * Failed SSH logins and fail2ban's bans, for the dashboard. The helper
 * reads them (sshd's journal and fail2ban's socket are root's); the answer
 * is cached briefly because a busy server's journal takes a moment to scan
 * and every open dashboard asks.
 */
@Injectable()
export class SshSecurityService {
  private cached?: { at: number; value: SecuritySshResult };

  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  async ssh(ticket: string, now = Date.now()): Promise<SecuritySshResult> {
    if (this.cached && now - this.cached.at < SSH_SECURITY_CACHE_MS)
      return this.cached.value;
    const value = await this.helper.call('security.ssh', {}, ticket);
    this.cached = { at: now, value };
    return value;
  }
}
