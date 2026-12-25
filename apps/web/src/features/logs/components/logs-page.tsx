import { Link } from "@tanstack/react-router";
import { PageHeader } from "@/components/layout/page-header";
import { cn } from "@/lib/cn";
import { LOG_TABS, type LogTab } from "../logs-tabs";
import { JournalView } from "./journal-view";
import { LogFilesView } from "./log-files-view";
import { LogsGuide } from "./logs-guide";
import { SchedulesView } from "./schedules-view";


const TAB_LABEL: Record<LogTab, string> = { journal: "Journal", files: "Files", scheduled: "Scheduled" };

/** Logs: the journal, log files and scheduled jobs, one tab each. */
export function LogsPage({ tab, file, unit }: { tab: LogTab; file?: string; unit?: string }) {
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <PageHeader title="Logs" description="What the server and its services have been saying, and what runs on a schedule." help={<LogsGuide />} />
      <nav aria-label="Log views" className="flex gap-1 border-b border-border">
        {LOG_TABS.map((t) => (
          <Link
            key={t}
            to="/logs"
            search={{ tab: t }}
            aria-current={t === tab ? "page" : undefined}
            className={cn(
              "-mb-px border-b-2 px-3 py-2 text-sm",
              t === tab ? "border-signal-strong font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {TAB_LABEL[t]}
          </Link>
        ))}
      </nav>
      {tab === "journal" ? <JournalView initialUnit={unit} /> : null}
      {tab === "files" ? <LogFilesView file={file} /> : null}
      {tab === "scheduled" ? <SchedulesView /> : null}
    </div>
  );
}
