import { Link } from "@tanstack/react-router";
import { ArrowLeft, DatabaseBackup } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { cn } from "@/lib/cn";
import { useMutation } from "@tanstack/react-query";
import { useSession } from "@/features/auth/auth-hooks";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import { dumpDownloadUrl, startDump, testSavedConnection } from "../databases-api";
import { databaseTabLabel, visibleDatabaseTabs, type DatabaseTab, type TableView } from "../database-tabs";
import { useHealthTabs } from "../database-health-hooks";
import type { Connection } from "../databases-contracts";
import { connectionWhere, engineLabel } from "../databases-format";
import { useConnection, useDriverPacks } from "../databases-hooks";
import { packForEngine } from "../driver-packs-format";
import { BrowseTab } from "./browse-tab";
import { AccessBadge } from "./databases-page";
import { ActivityTab } from "./activity-tab";
import { CouchGuide, DatabaseGuide, DocumentDatabaseGuide, GraphGuide, KeyValueGuide, SearchGuide, TimeSeriesGuide, WideColumnGuide } from "./databases-guides";
import { DriverPackPrompt } from "./driver-pack-prompt";
import { GraphBrowse } from "./graph-browse";
import { GraphQuery } from "./graph-query";
import { DocumentBrowse } from "./document-browse";
import { FlavourNote } from "./flavour-note";
import { DocumentQuery } from "./document-query";
import { KeyValueBrowse } from "./key-value-browse";
import { KeyValueConsole } from "./key-value-console";
import { OverviewTab } from "./overview-tab";
import { QueryTab } from "./query-tab";
import { SearchBrowse } from "./search-browse";
import { SearchQuery } from "./search-query";
import { TimeSeriesBrowse } from "./time-series-browse";
import { TimeSeriesQuery } from "./time-series-query";
import { UsersTab } from "./users-tab";

/** Engines the helper can dump (Memcached is a cache: nothing to keep). */
const DUMP_ENGINES = new Set(["postgresql", "mysql", "mariadb", "sqlite", "mongodb", "redis", "valkey"]);
/** SSH's own port is left out of "through user@host". */
const DEFAULT_SSH_PORT = 22;

export interface DatabaseSearch {
  tab: DatabaseTab;
  database?: string;
  schema?: string;
  table?: string;
  view: TableView;
  /** Key-value Browse: the open key, in base64. */
  key?: string;
  /** Document Browse: the open collection; search: the index; time series: the measurement (the bucket is database). */
  collection?: string;
}

/** One connection: Browse its data or Query it (the screens follow the engine's data model), and where the engine reports them its health, activity and accounts. */
export function DatabasePage({ id, search }: { id: string; search: DatabaseSearch }) {
  const connection = useConnection(id);
  const healthTabs = useHealthTabs(id);
  const session = useSession();
  const isAdmin = session.data?.role === "admin";
  const test = useMutation({ mutationFn: () => testSavedConnection(id) });
  const [tested, setTested] = useState(false);
  const [dumpError, setDumpError] = useState<string>();
  const [dumping, setDumping] = useState(false);
  const password = useWithPassword(setDumpError);
  const pack = packForEngine(connection.data?.engine);
  const packs = useDriverPacks(pack !== undefined);

  if (connection.isPending) return <LoadingState label="Opening the connection…" />;
  if (connection.isError) return <ErrorState message={connection.error.message} />;
  const c = connection.data;
  const tabs = visibleDatabaseTabs(healthTabs.data, isAdmin);
  // A tab the engine or role doesn't offer (an old link) falls back to Browse.
  const tab: DatabaseTab = tabs.includes(search.tab) || healthTabs.isPending || session.isPending ? search.tab : "browse";
  const canDump = isAdmin && c.local && DUMP_ENGINES.has(c.engine);
  // Until its driver is installed, the engine's screens would only fail.
  const needsPack = pack !== undefined && packs.data?.packs.find((p) => p.name === pack)?.installed === false;

  const downloadDump = () => {
    setDumpError(undefined);
    void password.run(async () => {
      setDumping(true);
      try {
        const started = await startDump(c.id, search.database);
        // A plain link: the browser streams the file to disk as it's written.
        const link = document.createElement("a");
        link.href = dumpDownloadUrl(started.dumpId);
        link.download = started.filename;
        link.click();
      } finally {
        setDumping(false);
      }
    });
  };

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <Link to="/databases" className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft aria-hidden className="h-4 w-4" />
        Databases
      </Link>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-3">
            {c.name}
            <AccessBadge readOnly={c.readOnly} />
          </span>
        }
        description={
          <span className="font-mono text-xs">
            {engineLabel(c.engine)} · {connectionWhere(c)}
            {c.ssh ? ` · through ${c.ssh.user}@${c.ssh.host}${c.ssh.port === DEFAULT_SSH_PORT ? "" : `:${c.ssh.port}`}` : ""}
          </span>
        }
        help={<ModelGuide connection={c} />}
        actions={
          <div className="flex flex-col items-end gap-1">
            <div className="flex gap-2">
            {canDump ? (
              <Button size="sm" variant="outline" isPending={dumping} pendingLabel="Starting…" onClick={downloadDump}>
                <DatabaseBackup aria-hidden className="h-3.5 w-3.5" />
                Download dump
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              isPending={test.isPending}
              pendingLabel="Testing…"
              onClick={() => {
                setTested(true);
                test.mutate();
              }}
            >
              Test connection
            </Button>
            </div>
            {dumpError ? <span className="text-xs text-danger">{dumpError}</span> : null}
            {tested && test.data ? (
              <span className={cn("text-xs", test.data.ok ? "text-signal-strong" : "text-danger")}>
                {test.data.ok ? `Connected in ${test.data.durationMs} ms` : test.data.message}
              </span>
            ) : null}
            {test.isError ? <span className="text-xs text-danger">{test.error.message}</span> : null}
          </div>
        }
      />
      <FlavourNote id={id} />
      <nav aria-label="Connection sections" className="-mx-1 flex gap-1 overflow-x-auto border-b border-border px-1">
        {tabs.map((t) => (
          <Link
            key={t}
            to="/databases/$id"
            params={{ id }}
            search={{ ...search, tab: t }}
            aria-current={t === tab ? "page" : undefined}
            className={cn(
              "-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm",
              t === tab ? "border-signal-strong font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {databaseTabLabel(t, c.model)}
          </Link>
        ))}
      </nav>
      {needsPack ? <DriverPackPrompt pack={pack} /> : null}
      {!needsPack && (tab === "browse" || tab === "query") ? <ModelTab connection={c} search={{ ...search, tab }} /> : null}
      {!needsPack && tab === "overview" && tabs.includes("overview") ? <OverviewTab connection={c} isAdmin={isAdmin} /> : null}
      {!needsPack && tab === "activity" && tabs.includes("activity") ? (
        <ActivityTab connection={c} endModes={healthTabs.data?.endModes ?? []} />
      ) : null}
      {!needsPack && tab === "users" && tabs.includes("users") ? <UsersTab connection={c} /> : null}
      <ReauthDialog open={password.asking} action="download a copy of this database" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </div>
  );
}

function ModelTab({ connection, search }: { connection: Connection; search: DatabaseSearch }) {
  const browse = search.tab === "browse";
  switch (connection.model) {
    case "key-value":
      return browse ? <KeyValueBrowse connection={connection} search={search} /> : <KeyValueConsole connection={connection} database={search.database} />;
    case "document":
      return browse ? (
        <DocumentBrowse connection={connection} search={search} />
      ) : (
        <DocumentQuery connection={connection} database={search.database} collection={search.collection} />
      );
    case "search":
      return browse ? <SearchBrowse connection={connection} search={search} /> : <SearchQuery connection={connection} index={search.collection} />;
    case "time-series":
      return browse ? <TimeSeriesBrowse connection={connection} search={search} /> : <TimeSeriesQuery connection={connection} bucket={search.database} />;
    case "graph":
      return browse ? <GraphBrowse connection={connection} search={search} /> : <GraphQuery connection={connection} database={search.database} />;
    default:
      return browse ? <BrowseTab connection={connection} search={search} /> : <QueryTab connection={connection} database={search.database} />;
  }
}

function ModelGuide({ connection }: { connection: Connection }) {
  if (connection.model === "key-value") return <KeyValueGuide engine={connection.engine} port={connection.port} />;
  if (connection.model === "document" && connection.engine === "couchdb") return <CouchGuide port={connection.port} />;
  if (connection.model === "document") return <DocumentDatabaseGuide port={connection.port} />;
  if (connection.model === "search") return <SearchGuide engine={connection.engine} port={connection.port} />;
  if (connection.model === "time-series") return <TimeSeriesGuide port={connection.port} />;
  if (connection.model === "graph") return <GraphGuide />;
  if (connection.capabilities.partitionKeyFilters) return <WideColumnGuide />;
  return <DatabaseGuide engine={connection.engine} />;
}
