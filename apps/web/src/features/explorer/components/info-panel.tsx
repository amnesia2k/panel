import { Link } from "@tanstack/react-router";
import { FileText, Globe, SquarePen } from "lucide-react";
import type { ReactNode } from "react";
import { linkButton } from "@/components/ui/link-styles";
import { Panel, PanelBody } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { formatBytes } from "@/features/files/format";
import type { Mode } from "../explorer-api";
import type { SiteUse } from "../explorer-contracts";
import { isLogFile, looksText } from "../explorer-format";
import { useInfo } from "../explorer-hooks";
import { formatPerm, kindLetter, toOctal } from "../perms";
import { terminal } from "../terminal";
import { DeniedNote } from "./denied-note";
import { TerminalHint } from "./terminal-hint";

/** How a site uses the path, in words: a change here reaches its visitors. */
const SITE_USES: Record<SiteUse["uses"], string> = {
  config: "this is its Nginx config",
  serves: "serves its pages from here",
  forwards: "forwards visitors to the app here",
};

function siteLine(site: SiteUse): string {
  return `${site.name}: ${SITE_USES[site.uses]}${site.enabled ? "" : " (turned off)"}`;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] gap-2 text-xs">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 font-mono break-all">{children}</dd>
    </div>
  );
}

function when(iso: string): string {
  return iso ? new Date(iso).toLocaleString() : "";
}

interface InfoPanelProps {
  path: string;
  mode: Mode;
  isAdmin: boolean;
}

/** What `stat` and `file` say about one path, in words, plus who a change runs as. */
export function InfoPanel({ path, mode, isAdmin }: InfoPanelProps) {
  const info = useInfo(path, mode);
  if (info.isPending) return <LoadingState label="Reading its details…" />;
  if (info.isError) return <ErrorState message={info.error.message} />;
  const i = info.data;
  if (i.denied) return <DeniedNote denied={i.denied} canRoot={isAdmin} />;
  const editable = isAdmin && i.kind === "file" && !i.locked;
  return (
    <Panel>
      <PanelBody className="flex flex-col gap-3">
        <h2 className="font-mono text-sm font-semibold break-all">{i.path}</h2>
        <dl className="flex flex-col gap-1.5">
          <Row label="What it is">{i.description || i.kind}</Row>
          {i.realPath && i.realPath !== i.path ? <Row label="Really at">{i.realPath}</Row> : null}
          {i.kind === "link" ? <Row label="Points to">{i.target + (i.broken ? " (missing)" : "")}</Row> : null}
          {i.kind !== "dir" ? <Row label="Size">{`${formatBytes(i.size)} (${i.size.toLocaleString()} bytes)`}</Row> : null}
          <Row label="Permissions">{`${kindLetter(i.kind, i.type)}${formatPerm(i.perm)} (${toOctal(i.perm)})`}</Row>
          <Row label="Owner">{`${i.owner}:${i.group} (uid ${i.uid}, gid ${i.gid})`}</Row>
          <Row label="Modified">{when(i.modified)}</Row>
          <Row label="Accessed">{when(i.accessed)}</Row>
          <Row label="Changed">{when(i.changed)}</Row>
          {i.package ? <Row label="Package">{`${i.package} (installed by apt: change it with care, an upgrade may replace it)`}</Row> : null}
          {i.panelId ? <Row label="Panel">{`Managed by Panel (${i.panelId}): the recipe that wrote it may write it again`}</Row> : null}
          {i.appFolder ? <Row label="App folder">{`${i.appFolder}: changes are made as its owner`}</Row> : null}
          {i.sites.length > 0 ? (
            <Row label={i.sites.length === 1 ? "Site" : "Sites"}>
              <ul className="flex flex-col gap-0.5">
                {i.sites.map((site) => (
                  <li key={`${site.file}:${site.uses}`}>{siteLine(site)}</li>
                ))}
              </ul>
            </Row>
          ) : null}
          {i.protected ? <Row label="Protected">{i.protected}</Row> : null}
          {i.check ? <Row label="Checked with">{`${i.check} before a save is kept`}</Row> : null}
          {i.secret ? <Row label="Secret">may hold passwords or keys: asks for your password again, and each read is logged</Row> : null}
          {i.locked ? <Row label="Never shown">one of Panel&apos;s own secrets</Row> : null}
          {isAdmin && i.writeAs ? <Row label="Changes run as">{i.writeAs}</Row> : null}
        </dl>
        <div className="flex flex-wrap gap-2">
          {editable && looksText(i.description) ? (
            <Link to="/files/edit" search={{ path: i.path }} className={linkButton}>
              <SquarePen aria-hidden className="h-4 w-4" />
              Edit
            </Link>
          ) : null}
          {i.sites.length > 0 ? (
            <Link to="/sites" className={linkButton}>
              <Globe aria-hidden className="h-4 w-4" />
              Open Sites
            </Link>
          ) : null}
          {isLogFile(i.path) ? (
            <Link to="/logs" search={{ tab: "files", file: i.path }} className={linkButton}>
              <FileText aria-hidden className="h-4 w-4" />
              Open in Logs
            </Link>
          ) : null}
        </div>
        <TerminalHint command={terminal.info(i.path, mode === "root")} />
      </PanelBody>
    </Panel>
  );
}
