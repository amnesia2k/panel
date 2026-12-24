import { Link } from "@tanstack/react-router";
import { ChevronRight, Lock, Search, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { Panel } from "@/components/ui/panel";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { useSession } from "@/features/auth/auth-hooks";
import { cn } from "@/lib/cn";
import type { ServiceUnit } from "../services-contracts";
import {
  countServices,
  enabledLabel,
  filterServices,
  SERVICE_FILTERS,
  serviceStateLabel,
  serviceTone,
  shortName,
  type ServiceFilter,
} from "../services-format";
import { useServices } from "../services-hooks";
import { ServicesGuide } from "./services-guide";

const FILTER_LABEL: Record<ServiceFilter, string> = {
  all: "All",
  running: "Running",
  failed: "Failed",
  stopped: "Stopped",
};

/** Every systemd service on the server, searchable, with its state. */
export function ServicesPage() {
  const services = useServices();
  const session = useSession();
  const isAdmin = session.data?.role === "admin";
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ServiceFilter>("all");

  const units = services.data ?? [];
  const counts = countServices(units);
  const shown = filterServices(units, query, filter);

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6">
      <PageHeader
        title="Services"
        description="The programs systemd keeps running on this server, and whether they are up."
        help={<ServicesGuide />}
      />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <label className="relative flex-1">
          <span className="sr-only">Search services</span>
          <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by name or description"
            className="h-10 w-full rounded-md border border-border bg-surface pr-3 pl-9 text-sm"
          />
        </label>
        <div role="group" aria-label="Show" className="flex flex-wrap gap-1.5">
          {SERVICE_FILTERS.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={filter === option}
              onClick={() => setFilter(option)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-full border border-border px-3 text-sm hover:bg-muted",
                "aria-pressed:border-signal-strong aria-pressed:bg-signal-soft aria-pressed:text-signal-strong",
                option === "failed" && counts.failed > 0 && filter !== option && "text-danger",
              )}
            >
              {FILTER_LABEL[option]}
              <span className="font-mono text-xs opacity-75">{counts[option]}</span>
            </button>
          ))}
        </div>
      </div>

      {services.isPending ? <LoadingState label="Reading the server's services…" /> : null}
      {services.isError ? <ErrorState message={services.error.message} /> : null}
      {services.data ? (
        shown.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-5 py-8 text-center text-sm text-muted-foreground">
            No service matches. Try another word, or show All.
          </p>
        ) : (
          <Panel className="overflow-hidden">
            <ul className="divide-y divide-border">
              {shown.map((unit) => (
                <li key={unit.name}>
                  <ServiceRow unit={unit} linked={isAdmin} />
                </li>
              ))}
            </ul>
          </Panel>
        )
      ) : null}
    </div>
  );
}

/** One row: stacks on phones, columns from sm up. Only admins open a unit (its log can hold secrets). */
function ServiceRow({ unit, linked }: { unit: ServiceUnit; linked: boolean }) {
  const body = (
    <>
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 font-mono text-sm font-medium">
          <span className="truncate">{shortName(unit.name)}</span>
          <GuardIcon guard={unit.guard} />
        </p>
        {unit.description && unit.description !== unit.name ? (
          <p className="truncate text-xs text-muted-foreground">{unit.description}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 sm:w-80 sm:justify-end">
        <span className="text-xs text-muted-foreground">{enabledLabel(unit.enabled)}</span>
        <StatusBadge tone={serviceTone(unit)}>{serviceStateLabel(unit)}</StatusBadge>
      </div>
      {linked ? <ChevronRight aria-hidden className="hidden h-4 w-4 shrink-0 text-muted-foreground sm:block" /> : null}
    </>
  );
  const shape = "flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:gap-4";
  if (!linked) return <div className={shape}>{body}</div>;
  return (
    <Link to="/services/$name" params={{ name: unit.name }} className={cn(shape, "hover:bg-muted/60")}>
      {body}
    </Link>
  );
}

function GuardIcon({ guard }: { guard: ServiceUnit["guard"] }) {
  if (guard === "locked") {
    return (
      <span title="Runs the panel: controlled from Settings">
        <Lock aria-label="Runs the panel" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      </span>
    );
  }
  if (guard === "confirm") {
    return (
      <span title="Keeps the server reachable: stopping it asks for your password">
        <ShieldAlert aria-label="Protected" className="h-3.5 w-3.5 shrink-0 text-amber-strong" />
      </span>
    );
  }
  return null;
}
