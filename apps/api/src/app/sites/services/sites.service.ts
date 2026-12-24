import { Inject, Injectable } from '@nestjs/common';
import type { SitesListResult } from '@panel/protocol';
import {
  HELPER_RPC,
  type HelperRpc,
} from '../../../common/helper/helper-rpc.interface';

/**
 * The Sites page's list. The helper reads Nginx's files (some are root's);
 * creating, changing and deleting sites go through the site recipes, like
 * every other change to the server.
 */
@Injectable()
export class SitesService {
  constructor(@Inject(HELPER_RPC) private readonly helper: HelperRpc) {}

  list(ticket: string): Promise<SitesListResult> {
    return this.helper.call('sites.list', {}, ticket);
  }
}
