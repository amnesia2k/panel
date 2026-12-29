import { useConnectionFlavour } from "../databases-hooks";

/** Feature names as the page calls them, for the "hidden here" list. */
const FEATURE_LABEL: Record<string, string> = {
  activity: "Running queries",
  endQuery: "Ending a query",
  slowQueries: "Slow queries",
  databaseSizes: "Database sizes",
  uptime: "Uptime",
  cacheHitRate: "Cache hit rate",
  replication: "Replication",
};

/**
 * Names the compatible engine behind a connection (CockroachDB through the
 * PostgreSQL adapter, TiDB through MySQL's…) and what the panel hides on
 * it, with why. Nothing for the original engines: there is nothing to say.
 */
export function FlavourNote({ id }: { id: string }) {
  const flavour = useConnectionFlavour(id);
  const f = flavour.data;
  if (!f || (!f.compatible && f.unsupported.length === 0 && f.notes.length === 0)) return null;
  return (
    <section aria-label="Engine" className="flex flex-col gap-1.5 rounded-md border border-border px-3 py-2 text-sm">
      <p>
        <strong>{f.label}</strong>
        {f.compatible ? <span className="text-muted-foreground"> answers this connection, speaking {f.speaks}.</span> : null}
      </p>
      {f.unsupported.length > 0 ? (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">Hidden on {f.name} ({f.unsupported.length})</summary>
          <ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
            {f.unsupported.map((u) => (
              <li key={u.feature}>
                <span className="font-medium text-foreground">{FEATURE_LABEL[u.feature] ?? u.feature}</span>: {u.reason}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {f.notes.map((note) => (
        <p key={note} className="text-xs text-muted-foreground">
          {note}
        </p>
      ))}
    </section>
  );
}
