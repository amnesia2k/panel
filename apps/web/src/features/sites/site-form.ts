import type { FormValues } from "@/features/setup/recipe-form";
import type { SiteEntry, SiteSettings } from "./sites-contracts";

/** The site recipes, built into the helper. */
export const SITE_RECIPE = "site";
export const SITE_REMOVE_RECIPE = "site-remove";
export const SITE_RENEW_RECIPE = "site-renew";

/** A site's stored settings as the site recipe's inputs, to edit it. */
export function siteInputs(s: SiteSettings): Record<string, unknown> {
  return {
    domain: s.domain,
    www: s.www,
    upstream: s.upstream,
    port: s.port ?? 3000,
    address: s.address ?? "",
    https: s.https,
    websocket: s.websocket,
    max_upload: s.maxUploadMb,
    enabled: s.enabled,
    staging: s.staging ?? false,
    compress: s.compress,
    aliases: (s.aliases ?? []).join(" "),
    auth_user: s.authUser ?? "",
    // Empty keeps the current password: it is never sent to the browser.
    auth_password: "",
    replace_existing: false,
  };
}

/** Fields that only matter for some answers stay out of the way. */
export function isSiteFieldHidden(name: string, values: FormValues): boolean {
  switch (name) {
    case "port":
      return values.upstream !== "port";
    case "address":
      return values.upstream !== "address";
    case "websocket":
      return values.upstream === "folder";
    case "staging":
      return values.https !== true;
    case "auth_password":
      return typeof values.auth_user !== "string" || values.auth_user.trim() === "";
    case "replace_existing":
      // Only when taking over a site set up outside the panel (Adopt).
      return values.replace_existing !== true;
    default:
      return false;
  }
}

/** Days left on a certificate, rounded down. */
export function daysLeft(expiresAt: string, now = Date.now()): number {
  return Math.floor((Date.parse(expiresAt) - now) / 86_400_000);
}

/** What "Adopt" fills the site form with, from a site set up outside the panel. */
export interface AdoptStart {
  domain: string;
  www: boolean;
  aliases: string;
  port?: number;
}

/**
 * The form for taking over an unmanaged site: its first name is the
 * domain, www.<domain> ticks www, the rest become extra domains.
 */
export function adoptStart(entry: SiteEntry): AdoptStart | undefined {
  const names = entry.names.filter((n) => n !== "_" && n.includes("."));
  const domain = names.find((n) => !n.startsWith("www.")) ?? names[0];
  if (!domain) return undefined;
  const rest = names.filter((n) => n !== domain && n !== `www.${domain}`);
  return { domain, www: names.includes(`www.${domain}`), aliases: rest.join(" "), port: entry.proxyPort };
}
