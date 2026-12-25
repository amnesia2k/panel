import type { SitesList } from "@/features/sites/sites-contracts";

/** The panel's own site (Settings › Panel address), if it has one. */
export function panelSite(list: SitesList | undefined) {
  const site = list?.sites.find((s) => s.settings?.upstream === "panel");
  const settings = site?.settings;
  if (!site || !settings) return undefined;
  return {
    domain: settings.domain,
    url: `https://${settings.domain}${settings.basePath ?? ""}/`,
    enabled: site.enabled && settings.enabled,
    certificate: site.certificate,
  };
}
