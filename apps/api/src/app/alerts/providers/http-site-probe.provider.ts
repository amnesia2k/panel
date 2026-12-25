import { Injectable } from '@nestjs/common';
import { SITE_PROBE_TIMEOUT_MS } from '../alerts.constants';
import type { SiteProbe } from './site-probe.interface';

/** HTTP 500 and up: the server answered, but the app behind it is broken. */
const SERVER_ERROR = 500;

/**
 * Requests the site's front page by its public name, as a visitor would,
 * so a lapsed DNS record or a broken certificate counts as down too.
 * Redirects aren't followed: a redirect is an answer.
 */
@Injectable()
export class HttpSiteProbe implements SiteProbe {
  async isUp(domain: string, https: boolean): Promise<boolean> {
    try {
      const response = await fetch(
        `${https ? 'https' : 'http'}://${domain}/`,
        {
          method: 'GET',
          redirect: 'manual',
          headers: { 'user-agent': 'Panel uptime check' },
          signal: AbortSignal.timeout(SITE_PROBE_TIMEOUT_MS),
        },
      );
      await response.body?.cancel();
      return response.status < SERVER_ERROR;
    } catch {
      return false;
    }
  }
}
