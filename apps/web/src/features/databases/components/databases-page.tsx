import { Link, useNavigate } from "@tanstack/react-router";
import { Database, FileText, KeyRound, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { InlineError } from "@/components/ui/inline-error";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import type { Connection, DatabasesOverview, Discovered } from "../databases-contracts";
import { accountRecipeFor, connectionWhere, discoveredPrefill, discoveredWhere, engineLabel } from "../databases-format";
import { useDatabases, useDeleteConnection, useOpenSqlite } from "../databases-hooks";
import { AccessDialog } from "./access-dialog";
import { ConnectionDialog, type ConnectionPrefill } from "./connection-dialog";
import { DatabasesGuide } from "./databases-guides";

/** Databases: what runs on this server, then the saved connections. */
export function DatabasesPage() {
  const overview = useDatabases();
  const [adding, setAdding] = useState(false);
  const canManage = overview.data?.canManage === true;

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-6">
      <PageHeader
        title="Databases"
        description="Browse and query SQL, key-value, document, search and time-series databases. Read-only unless you choose otherwise."
        help={<DatabasesGuide />}
        actions={
          canManage ? (
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus aria-hidden className="h-4 w-4" />
              Add connection
            </Button>
          ) : null
        }
      />
      {overview.isPending ? <LoadingState label="Looking for databases…" /> : null}
      {overview.isError ? <ErrorState message={overview.error.message} /> : null}
      {overview.data ? (
        <>
          <Connections overview={overview.data} onAdd={() => setAdding(true)} />
          {canManage ? <FoundHere overview={overview.data} /> : null}
        </>
      ) : null}
      {adding && overview.data ? <ConnectionDialog engines={overview.data.engines} onClose={() => setAdding(false)} /> : null}
    </div>
  );
}

function Connections({ overview, onAdd }: { overview: DatabasesOverview; onAdd: () => void }) {
  const remove = useDeleteConnection();
  const [removing, setRemoving] = useState<Connection>();
  const [editing, setEditing] = useState<Connection>();

  if (overview.connections.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-5 py-8 text-center text-sm text-muted-foreground">
        <p>No saved connections yet.</p>
        {overview.canManage ? (
          <Button size="sm" variant="outline" onClick={onAdd}>
            Add a connection
          </Button>
        ) : (
          <p>An admin adds connections; you can browse them once they do.</p>
        )}
      </div>
    );
  }
  return (
    <Panel className="overflow-hidden">
      <PanelHeader title="Connections" icon={<Database aria-hidden className="h-4 w-4" />} />
      <ul className="divide-y divide-border">
        {overview.connections.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <Link to="/databases/$id" params={{ id: c.id }} search={{ tab: "browse", view: "rows" }} className="min-w-0 flex-1 hover:underline">
              <span className="block font-medium">{c.name}</span>
              <span className="block truncate font-mono text-xs text-muted-foreground">
                {engineLabel(c.engine)} · {connectionWhere(c)}
              </span>
            </Link>
            <AccessBadge readOnly={c.readOnly} />
            {overview.canManage ? (
              <div className="flex gap-1">
                <Button size="sm" variant="ghost" onClick={() => setEditing(c)}>
                  Edit
                </Button>
                <Button size="icon" variant="ghost" aria-label={`Remove ${c.name}`} onClick={() => setRemoving(c)}>
                  <Trash2 aria-hidden className="h-4 w-4" />
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {remove.isError ? <InlineError className="px-5 pb-3">{remove.error.message}</InlineError> : null}
      {editing ? <ConnectionDialog engines={overview.engines} connection={editing} onClose={() => setEditing(undefined)} /> : null}
      {removing ? (
        <ConfirmDialog
          title={`Remove ${removing.name}?`}
          confirmLabel="Remove"
          destructive
          onCancel={() => setRemoving(undefined)}
          onConfirm={() => {
            remove.mutate(removing.id);
            setRemoving(undefined);
          }}
        >
          The panel forgets this connection and its saved password. The database itself is not touched.
        </ConfirmDialog>
      ) : null}
    </Panel>
  );
}

/** A connection's mode, the same everywhere it is shown. */
export function AccessBadge({ readOnly }: { readOnly: boolean }) {
  return <StatusBadge tone={readOnly ? "neutral" : "attention"}>{readOnly ? "Read-only" : "Read-write"}</StatusBadge>;
}

function FoundHere({ overview }: { overview: DatabasesOverview }) {
  const [access, setAccess] = useState<Discovered>();
  const [connecting, setConnecting] = useState<ConnectionPrefill>();
  if (overview.discovered.length === 0 && !overview.discoverError) {
    return (
      <p className="rounded-lg border border-dashed border-border px-5 py-6 text-center text-sm text-muted-foreground">
        No databases found running on this server. Install one from{" "}
        <Link to="/setup" className="text-signal-strong hover:underline">
          Server setup
        </Link>
        , or add a connection to one elsewhere.
      </p>
    );
  }
  return (
    <Panel className="overflow-hidden">
      <PanelHeader title="Found on this server" icon={<KeyRound aria-hidden className="h-4 w-4" />} />
      {overview.discoverError ? <PanelBody className="pt-3 text-sm text-danger">{overview.discoverError}</PanelBody> : null}
      <ul className="divide-y divide-border">
        {overview.discovered.map((d) => (
          <li key={`${d.engine}:${d.source}:${d.path || d.socket || d.port}:${d.container}`} className="flex flex-wrap items-center gap-3 px-5 py-3">
            <div className="min-w-0 flex-1">
              <span className="block font-medium">
                {engineLabel(d.engine)}
                {d.version ? <span className="font-normal text-muted-foreground"> {d.version}</span> : null}
              </span>
              <span className="block truncate font-mono text-xs text-muted-foreground">{discoveredWhere(d)}</span>
            </div>
            <DiscoveredAction found={d} onAccess={() => setAccess(d)} onConnect={setConnecting} />
          </li>
        ))}
      </ul>
      {access ? <AccessDialog found={access} onClose={() => setAccess(undefined)} /> : null}
      {connecting ? <ConnectionDialog engines={overview.engines} prefill={connecting} onClose={() => setConnecting(undefined)} /> : null}
    </Panel>
  );
}

function DiscoveredAction({
  found,
  onAccess,
  onConnect,
}: {
  found: Discovered;
  onAccess: () => void;
  onConnect: (prefill: ConnectionPrefill) => void;
}) {
  const open = useOpenSqlite();
  const navigate = useNavigate();
  const existing = found.connectionIds[0];
  const prefill = discoveredPrefill(found);
  // A container's engine isn't reachable the way the recipes log in (as the
  // engine's own system account), so only engines installed here get it.
  const account = accountRecipeFor(found.engine, found.source === "process");

  if (!found.supported) return <StatusBadge tone="neutral">Coming later</StatusBadge>;
  if (found.source === "file") {
    return (
      <div className="flex flex-col items-end gap-1">
        <Button
          size="sm"
          variant="outline"
          isPending={open.isPending}
          pendingLabel="Opening…"
          onClick={() => {
            if (existing) {
              void navigate({ to: "/databases/$id", params: { id: existing }, search: { tab: "browse", view: "rows" } });
              return;
            }
            open.mutate(found.path, {
              onSuccess: (c) => void navigate({ to: "/databases/$id", params: { id: c.id }, search: { tab: "browse", view: "rows" } }),
            });
          }}
        >
          <FileText aria-hidden className="h-4 w-4" />
          Open read-only
        </Button>
        {open.isError ? <InlineError>{open.error.message}</InlineError> : null}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      {account ? (
        <Link
          to="/setup/recipes/$recipeId"
          params={{ recipeId: account.recipeId }}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-sm hover:bg-muted"
        >
          <Plus aria-hidden className="h-4 w-4" />
          {account.label}
        </Link>
      ) : null}
      {existing ? (
        <Link
          to="/databases/$id"
          params={{ id: existing }}
          search={{ tab: "browse", view: "rows" }}
          className="inline-flex h-8 items-center rounded-md border border-border px-3 text-sm hover:bg-muted"
        >
          Open
        </Link>
      ) : null}
      {found.canCreateAccess ? (
        <Button size="sm" variant={existing ? "ghost" : "outline"} onClick={onAccess}>
          {existing ? "Manage access" : "Let the panel log in"}
        </Button>
      ) : null}
      {!found.canCreateAccess && !existing && prefill ? (
        <Button size="sm" variant="outline" onClick={() => onConnect(prefill)}>
          Connect
        </Button>
      ) : null}
    </div>
  );
}
