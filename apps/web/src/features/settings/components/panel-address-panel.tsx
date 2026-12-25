import { Link } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { linkButton } from "@/components/ui/link-styles";
import { InlineError } from "@/components/ui/inline-error";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { LoadingState } from "@/components/ui/state-panels";
import { serverHost } from "@/features/setup/guides/guide-context";
import { PanelDomainGuide } from "@/features/setup/guides/panel-guides";
import { useSites } from "@/features/sites/sites-hooks";
import { panelSite } from "../panel-address";

/** Settings › Panel address (admins): the panel on a domain with HTTPS, through the Sites engine. */
export function PanelAddressPanel() {
  const sites = useSites();
  const current = panelSite(sites.data);
  return (
    <Panel>
      <PanelHeader title="Panel address" />
      <PanelBody className="flex flex-col gap-3 text-sm">
        {sites.isPending ? <LoadingState /> : null}
        {sites.isError ? <InlineError>{sites.error.message}</InlineError> : null}
        {sites.data && current ? (
          <p>
            The panel is also at{" "}
            <a href={current.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium hover:underline">
              {current.url}
              <ExternalLink aria-hidden className="h-3.5 w-3.5 text-muted-foreground" />
            </a>
            {current.enabled ? "" : " (its site is off)"}. Its address and port keep working too.
          </p>
        ) : null}
        {sites.data && !current ? (
          <p className="text-muted-foreground">
            Open the panel at a domain of yours, like https://panel.example.com, with a free certificate. The address you use now
            keeps working.
          </p>
        ) : null}
        {sites.data?.nginx === "missing" ? (
          <p className="text-muted-foreground">
            Needs Nginx: apply{" "}
            <Link to="/setup" className="underline">
              Server setup › Web server
            </Link>{" "}
            first.
          </p>
        ) : null}
        <PanelDomainGuide host={serverHost()} me="" values={{ domain: current?.domain ?? "" }} />
        <div>
          <Link to="/settings/panel-address" className={linkButton}>
            {current ? "Change the domain" : "Set up a domain"}
          </Link>
        </div>
      </PanelBody>
    </Panel>
  );
}
