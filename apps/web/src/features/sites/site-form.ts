import type { FormValues } from "@/features/setup/recipe-form";
import type { SiteSettings } from "./sites-contracts";

/** The site recipes, built into the helper. */
export const SITE_RECIPE = "site";
export const SITE_REMOVE_RECIPE = "site-remove";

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
    default:
      return false;
  }
}

/** Days left on a certificate, rounded down. */
export function daysLeft(expiresAt: string, now = Date.now()): number {
  return Math.floor((Date.parse(expiresAt) - now) / 86_400_000);
}
