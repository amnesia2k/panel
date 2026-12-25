import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { HelpGuide } from "@/components/help/help-guide";
import { PageHeader } from "@/components/layout/page-header";
import { LogFileViewer } from "@/features/logs/components/log-file-viewer";
import { cn } from "@/lib/cn";

type Which = "access" | "error";

/** Matches SiteAccessLog / SiteErrorLog in the helper's vhost.go. */
const logPath = (domain: string, which: Which) => `/var/log/nginx/${domain}.${which}.log`;

/** One site's Nginx logs: every visit, and what went wrong. */
export function SiteLogsPage({ domain }: { domain: string }) {
  const [which, setWhich] = useState<Which>("access");
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <PageHeader
        eyebrow={
          <Link to="/sites" className="inline-flex items-center gap-1.5 text-muted-foreground hover:text-foreground">
            <ArrowLeft aria-hidden className="h-4 w-4" />
            Sites
          </Link>
        }
        title={<span className="font-mono">{domain}</span>}
        description="Nginx's logs for this site: each visit, and the errors behind a 502 or a blocked request."
        help={
          <HelpGuide title="Need help? Reading a site's logs">
            <ul className="flex list-disc flex-col gap-1 pl-5">
              <li>
                <strong>Visits</strong>: one line per request: the visitor&apos;s address, time, page, status code (200 fine, 404 not
                found, 502 the app didn&apos;t answer) and browser.
              </li>
              <li>
                <strong>Errors</strong>: what Nginx couldn&apos;t do, like reaching the app (<code>connect() failed</code> means the app
                is down or on another port).
              </li>
              <li>Sites set up before this panel version log to the shared files until they are saved again (Edit, then Apply).</li>
            </ul>
          </HelpGuide>
        }
      />
      <div role="group" aria-label="Which log" className="flex gap-1.5">
        {(["access", "error"] as const).map((w) => (
          <button
            key={w}
            type="button"
            aria-pressed={which === w}
            onClick={() => setWhich(w)}
            className={cn(
              "h-8 rounded-full border border-border px-3 text-sm hover:bg-muted",
              "aria-pressed:border-signal-strong aria-pressed:bg-signal-soft aria-pressed:text-signal-strong",
            )}
          >
            {w === "access" ? "Visits" : "Errors"}
          </button>
        ))}
      </div>
      <LogFileViewer
        key={which}
        path={logPath(domain, which)}
        missing={`This site has no ${which === "access" ? "visits" : "error"} log of its own yet: it was set up before sites got their own log files. Open Edit and apply it once, or read the shared /var/log/nginx/${which}.log in Logs › Files.`}
      />
    </div>
  );
}
