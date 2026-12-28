import { z } from "zod";

/** Mirrors packages/protocol (SitesListResult); checked at the edge like every API answer. */
export const SITE_UPSTREAMS = ["port", "address", "folder"] as const;
export type SiteUpstream = (typeof SITE_UPSTREAMS)[number];

export const siteSettingsSchema = z.object({
  domain: z.string(),
  www: z.boolean(),
  // panel: the panel's own site (Settings › Panel address), never in the site form.
  upstream: z.enum([...SITE_UPSTREAMS, "panel"]),
  port: z.number().int().optional(),
  address: z.string().optional(),
  https: z.boolean(),
  websocket: z.boolean(),
  maxUploadMb: z.number().int(),
  enabled: z.boolean(),
  staging: z.boolean().optional(),
  compress: z.boolean(),
  aliases: z.array(z.string()).optional(),
  authUser: z.string().optional(),
  basePath: z.string().optional(),
  /** The vhost's file name when it isn't <domain>.conf, like "api". */
  file: z.string().optional(),
  /** The admin wrote the vhost in the form's last step; config holds it. */
  custom: z.boolean().optional(),
});
export type SiteSettings = z.infer<typeof siteSettingsSchema>;

export const siteEntrySchema = z.object({
  file: z.string(),
  names: z.array(z.string()),
  managed: z.boolean(),
  enabled: z.boolean(),
  settings: siteSettingsSchema.optional(),
  proxyPort: z.number().int().optional(),
  certificate: z.object({ names: z.array(z.string()), expiresAt: z.iso.datetime({ offset: true }) }).optional(),
  /** A managed vhost without the panel's two header lines. */
  config: z.string().optional(),
});
export type SiteEntry = z.infer<typeof siteEntrySchema>;

export const sitesListSchema = z.object({
  nginx: z.enum(["sites-enabled", "conf.d", "missing"]),
  sites: z.array(siteEntrySchema),
});
export type SitesList = z.infer<typeof sitesListSchema>;
