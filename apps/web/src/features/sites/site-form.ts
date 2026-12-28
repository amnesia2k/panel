import type { FormValues } from "@/features/setup/recipe-form";
import type { RecipePlan } from "@/features/setup/setup-contracts";
import type { SiteEntry, SiteSettings } from "./sites-contracts";

/** The site recipes, built into the helper. */
export const SITE_RECIPE = "site";
export const SITE_REMOVE_RECIPE = "site-remove";
export const SITE_RENEW_RECIPE = "site-renew";

/** The input holding the configuration edited in the form's last step. */
export const CUSTOM_CONFIG_INPUT = "custom_config";

/**
 * A site's stored settings as the site recipe's inputs, to edit it. A site
 * whose configuration the admin wrote sends it back, so applying the form
 * keeps it instead of rebuilding it.
 */
export function siteInputs(s: SiteSettings, config?: string): Record<string, unknown> {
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
    file_name: s.file ?? "",
    [CUSTOM_CONFIG_INPUT]: s.custom === true ? (config ?? "") : "",
  };
}

/** What the helper names a new site's file when the field is empty: the domain's first label. */
export function defaultFileName(domain: string): string {
  const label = domain.trim().toLowerCase().split(".")[0] ?? "";
  return /^[a-z0-9][a-z0-9-]{0,62}$/.test(label) ? label : "";
}

/** Starts the settings line the helper reads a managed vhost back from. */
const SITE_META_PREFIX = "# panel-site: ";

/** Strips the panel's marker and settings lines: they are always the panel's own. */
export function configBody(content: string): string {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  let start = 0;
  while (start < lines.length && (lines[start]?.includes("Managed by Panel (recipe ") || lines[start]?.startsWith(SITE_META_PREFIX))) start++;
  if (start > 0 && lines[start]?.trim() === "") start++;
  return lines.slice(start).join("\n").trimEnd();
}

/**
 * The configuration the plan ends with, to edit: the last write of the
 * site's vhost (the HTTPS one, after the certificate), without its header.
 */
export function plannedConfig(plan: RecipePlan): string | undefined {
  for (let i = plan.changes.length - 1; i >= 0; i--) {
    const change = plan.changes[i];
    if (change?.kind === "file.write" && change.content !== undefined && change.content.split("\n", 3).some((l) => l.startsWith(SITE_META_PREFIX))) {
      return configBody(change.content);
    }
  }
  return undefined;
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
    case CUSTOM_CONFIG_INPUT:
      // Edited in the form's last step, after the preview.
      return true;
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
