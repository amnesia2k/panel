import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { cn } from "@/lib/cn";
import { useMutation } from "@tanstack/react-query";
import { testSavedConnection } from "../databases-api";
import { DATABASE_TABS, databaseTabLabel, type DatabaseTab, type TableView } from "../database-tabs";
import type { Connection } from "../databases-contracts";
import { connectionWhere, engineLabel } from "../databases-format";
import { useConnection } from "../databases-hooks";
import { BrowseTab } from "./browse-tab";
import { AccessBadge } from "./databases-page";
import { DatabaseGuide, DocumentDatabaseGuide, KeyValueGuide } from "./databases-guides";
import { DocumentBrowse } from "./document-browse";
import { DocumentQuery } from "./document-query";
import { KeyValueBrowse } from "./key-value-browse";
import { KeyValueConsole } from "./key-value-console";
import { QueryTab } from "./query-tab";

export interface DatabaseSearch {
  tab: DatabaseTab;
  database?: string;
  schema?: string;
  table?: string;
  view: TableView;
  /** Key-value Browse: the open key, in base64. */
  key?: string;
  /** Document Browse: the open collection. */
  collection?: string;
}

/** One connection: Browse its data, or Query it. Which screens depends on the engine's data model. */
export function DatabasePage({ id, search }: { id: string; search: DatabaseSearch }) {
  const connection = useConnection(id);
  const test = useMutation({ mutationFn: () => testSavedConnection(id) });
  const [tested, setTested] = useState(false);

  if (connection.isPending) return <LoadingState label="Opening the connection…" />;
  if (connection.isError) return <ErrorState message={connection.error.message} />;
  const c = connection.data;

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
          </span>
        }
        help={<ModelGuide connection={c} />}
        actions={
          <div className="flex flex-col items-end gap-1">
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
            {tested && test.data ? (
              <span className={cn("text-xs", test.data.ok ? "text-signal-strong" : "text-danger")}>
                {test.data.ok ? `Connected in ${test.data.durationMs} ms` : test.data.message}
              </span>
            ) : null}
            {test.isError ? <span className="text-xs text-danger">{test.error.message}</span> : null}
          </div>
        }
      />
      <nav aria-label="Connection sections" className="-mx-1 flex gap-1 overflow-x-auto border-b border-border px-1">
        {DATABASE_TABS.map((t) => (
          <Link
            key={t}
            to="/databases/$id"
            params={{ id }}
            search={{ ...search, tab: t }}
            aria-current={t === search.tab ? "page" : undefined}
            className={cn(
              "-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm",
              t === search.tab ? "border-signal-strong font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {databaseTabLabel(t, c.model)}
          </Link>
        ))}
      </nav>
      <ModelTab connection={c} search={search} />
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
    default:
      return browse ? <BrowseTab connection={connection} search={search} /> : <QueryTab connection={connection} database={search.database} />;
  }
}

function ModelGuide({ connection }: { connection: Connection }) {
  if (connection.model === "key-value") return <KeyValueGuide engine={connection.engine} port={connection.port} />;
  if (connection.model === "document") return <DocumentDatabaseGuide port={connection.port} />;
  return <DatabaseGuide />;
}
