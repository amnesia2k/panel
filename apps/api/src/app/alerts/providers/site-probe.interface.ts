/** DI token for SiteProbe. */
export const SITE_PROBE = Symbol('SITE_PROBE');

/** Asks a site whether it answers. */
export interface SiteProbe {
  /** True when the site answered with anything below 500. */
  isUp(domain: string, https: boolean): Promise<boolean>;
}
