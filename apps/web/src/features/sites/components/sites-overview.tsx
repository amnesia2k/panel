import { Link } from "@tanstack/react-router";
import { ExternalLink, Plus } from "lucide-react";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { linkButton, primaryLink } from "@/components/ui/link-styles";
import { StatusBadge } from "@/components/ui/status-badge";
import type { StatusTone } from "@/components/ui/status-tones";
import { useSession } from "@/features/auth/auth-hooks";
import { adoptStart, daysLeft } from "../site-form";
import type { SiteEntry, SitesList } from "../sites-contracts";
import { useSites } from "../sites-hooks";
import { SitesPageGuide } from "./site-guides";
import { PageHeader } from "@/components/layout/page-header";
import { OpenTerminalHere } from "@/features/terminal/components/open-terminal-here";

/** A certificate this close to expiry is worth a look: certbot renews at 30 days left. */
const CERT_WARN_DAYS = 20;

/** Sites: the domains Nginx serves, the ones the panel made and the rest. */
export function SitesOverview() {
  const session = useSession();
  const sites = useSites();
  const isAdmin = session.data?.role === "admin";
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <PageHeader
        title="Sites"
        description="Put a domain in front of an app or a folder, with HTTPS from Let's Encrypt that renews by itself."
        help={<SitesPageGuide />}
        actions={
          isAdmin && sites.data?.nginx !== "missing" ? (
            <Link to="/sites/new" className={primaryLink}>
              <Plus aria-hidden className="h-4 w-4" />
              Add a site
            </Link>
          ) : null
        }
      />
      {sites.isPending ? <LoadingState /> : null}
      {sites.isError ? <ErrorState message={sites.error.message} /> : null}
      {sites.data ? <SitesLists data={sites.data} isAdmin={isAdmin} /> : null}
    </div>
  );
}

function SitesLists({ data, isAdmin }: { data: SitesList; isAdmin: boolean }) {
  if (data.nginx === "missing") {
    return (
      <Panel>
        <PanelBody className="flex flex-col gap-3 text-sm">
          <p>Nginx isn't installed, and sites need it.</p>
          <Link to="/setup/recipes/$recipeId" params={{ recipeId: "web-server" }} className={`${linkButton} w-fit`}>
            Set up the web server
          </Link>
        </PanelBody>
      </Panel>
    );
  }
  const managed = data.sites.filter((s) => s.managed);
  const other = data.sites.filter((s) => !s.managed);
  return (
    <>
      <Panel>
        <PanelHeader title="Your sites" />
        <PanelBody>
          {managed.length === 0 ? (
            <p className="text-sm text-muted-foreground">No sites yet. Add one to point a domain at an app on this server.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-border">
              {managed.map((site) => (
                <ManagedSite key={site.file} site={site} isAdmin={isAdmin} />
              ))}
            </ul>
          )}
        </PanelBody>
      </Panel>
      {other.length > 0 ? (
        <Panel>
          <PanelHeader title="Other sites on this server" />
          <PanelBody className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              Set up outside the panel. They are shown so you know the domains are taken; the panel never changes them.
            </p>
            <ul className="flex flex-col divide-y divide-border">
              {other.map((site) => (
                <OtherSite key={site.file} site={site} isAdmin={isAdmin} />
              ))}
            </ul>
          </PanelBody>
        </Panel>
      ) : null}
    </>
  );
}

function ManagedSite({ site, isAdmin }: { site: SiteEntry; isAdmin: boolean }) {
  const s = site.settings;
  if (!s) return null;
  const scheme = s.https ? "https" : "http";
  return (
    <li className="flex flex-col gap-2 py-4 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <a href={`${scheme}://${s.domain}${s.basePath ?? ""}`} target="_blank" rel="noreferrer" className="flex items-center gap-1 font-medium hover:underline">
          {s.domain}
          <ExternalLink aria-hidden className="h-3.5 w-3.5 text-muted-foreground" />
        </a>
        {s.enabled ? <StatusBadge tone="healthy">On</StatusBadge> : <StatusBadge tone="neutral">Off</StatusBadge>}
        <HttpsBadge site={site} />
        {s.authUser ? <StatusBadge tone="neutral">Login required</StatusBadge> : null}
      </div>
      <p className="text-sm text-muted-foreground">
        {s.www ? `Also www.${s.domain}. ` : ""}
        {s.aliases && s.aliases.length > 0 ? `Also ${s.aliases.join(", ")}. ` : ""}
        {describeUpstream(site)}
      </p>
      {isAdmin ? (
        <div className="flex flex-wrap gap-2">
          {s.upstream === "panel" ? (
            <Link to="/settings" search={{ tab: "access" }} className={linkButton}>
              Settings
            </Link>
          ) : (
            <Link to="/sites/edit/$domain" params={{ domain: s.domain }} className={linkButton}>
              Edit
            </Link>
          )}
          <Link to="/sites/logs/$domain" params={{ domain: s.domain }} className={linkButton}>
            Logs
          </Link>
          {/* A folder site serves /var/www/<domain> (describeUpstream). */}
          {s.upstream === "folder" ? <OpenTerminalHere dir={`/var/www/${s.domain}`} /> : null}
          {s.https && site.certificate ? (
            <Link to="/sites/renew/$domain" params={{ domain: s.domain }} className={linkButton}>
              Renew certificate
            </Link>
          ) : null}
          <Link to="/sites/delete/$domain" params={{ domain: s.domain }} className={linkButton}>
            Delete
          </Link>
        </div>
      ) : null}
    </li>
  );
}

/** A site set up outside the panel: read-only, with Adopt for admins. */
function OtherSite({ site, isAdmin }: { site: SiteEntry; isAdmin: boolean }) {
  const adopt = site.enabled ? adoptStart(site) : undefined;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 text-sm">
      <span className="font-medium">{site.names.length > 0 ? site.names.join(", ") : "(no domain: the default site)"}</span>
      <code className="text-xs text-muted-foreground">{site.file}</code>
      {site.enabled ? null : <StatusBadge tone="neutral">Off</StatusBadge>}
      {isAdmin && adopt ? (
        <Link
          to="/sites/new"
          search={{ adopt: adopt.domain, www: adopt.www || undefined, aliases: adopt.aliases || undefined, port: adopt.port }}
          className={`${linkButton} ml-auto`}
        >
          Adopt
        </Link>
      ) : null}
    </li>
  );
}

function HttpsBadge({ site }: { site: SiteEntry }) {
  if (!site.settings?.https) return <StatusBadge tone="attention">HTTP only</StatusBadge>;
  if (!site.certificate) return <StatusBadge tone="danger">No certificate</StatusBadge>;
  const days = daysLeft(site.certificate.expiresAt);
  const tone: StatusTone = days < 0 ? "danger" : days < CERT_WARN_DAYS ? "attention" : "healthy";
  const label = days < 0 ? "Certificate expired" : `HTTPS, ${days} ${days === 1 ? "day" : "days"} left`;
  return <StatusBadge tone={tone}>{label}</StatusBadge>;
}

function describeUpstream(site: SiteEntry): string {
  const s = site.settings;
  if (!s) return "";
  switch (s.upstream) {
    case "port":
      return `Sends visitors to the app on port ${s.port ?? 3000}.`;
    case "address":
      return `Sends visitors to ${s.address ?? ""}.`;
    case "folder":
      return `Serves the files in /var/www/${s.domain}.`;
    case "panel":
      return "Opens this panel. Change it under Settings › Panel address.";
  }
}
