import { useState } from "react";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { SelectField } from "@/components/ui/select";
import { LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { TextField } from "@/components/ui/text-field";
import type { AuditFilter } from "../security-contracts";
import { AUDIT_PAGE_SIZE, formatWhen } from "../security-format";
import { useAuditPage } from "../security-hooks";
import { AuditGuide } from "./security-guides";

const RESULTS = [
  { value: "", label: "Any result" },
  { value: "ok", label: "Succeeded" },
  { value: "failed", label: "Failed" },
] as const;

/** Settings › Audit log (admins): newest first, filtered, a page at a time. */
export function AuditPanel() {
  const [filter, setFilter] = useState<AuditFilter>({ action: "", user: "", result: "", offset: 0 });
  const page = useAuditPage(filter, true);
  const change = (patch: Partial<AuditFilter>) => setFilter({ ...filter, ...patch, offset: 0 });
  const shown = page.data?.events.length ?? 0;

  return (
    <Panel>
      <PanelHeader title="Audit log" />
      <PanelBody className="flex flex-col gap-3 text-sm">
        <div className="grid gap-3 sm:grid-cols-3">
          <TextField label="Action starts with" placeholder="login" spellCheck={false} value={filter.action} onChange={(e) => change({ action: e.target.value })} />
          <TextField label="Account" placeholder="deploy" spellCheck={false} autoCapitalize="none" value={filter.user} onChange={(e) => change({ user: e.target.value })} />
          <SelectField
            label="Result"
            value={filter.result}
            options={RESULTS}
            onChange={(value) => change({ result: value as AuditFilter["result"] })}
          />
        </div>
        {page.isPending ? <LoadingState /> : null}
        {page.isError ? <InlineError>{page.error.message}</InlineError> : null}
        {page.data ? (
          <>
            {page.data.events.length === 0 ? <p className="text-muted-foreground">Nothing matches.</p> : null}
            <ul className="divide-y divide-border rounded-md border border-border">
              {page.data.events.map((e, i) => (
                <li key={`${e.time}-${i}`} className="flex flex-col gap-0.5 px-3 py-2">
                  <span className="flex flex-wrap items-center gap-2">
                    <StatusBadge tone={e.ok ? "healthy" : "danger"}>{e.ok ? "OK" : "Failed"}</StatusBadge>
                    <span className="font-mono">{e.action}</span>
                    {e.user ? <span className="text-muted-foreground">by {e.user}</span> : null}
                    {e.remoteIp ? <span className="font-mono text-xs text-muted-foreground">{e.remoteIp}</span> : null}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {formatWhen(e.time)}
                    {e.detail ? ` · ${e.detail}` : ""}
                  </span>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={filter.offset === 0}
                onClick={() => setFilter({ ...filter, offset: Math.max(0, filter.offset - AUDIT_PAGE_SIZE) })}
              >
                Newer
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={filter.offset + shown >= page.data.total}
                onClick={() => setFilter({ ...filter, offset: filter.offset + AUDIT_PAGE_SIZE })}
              >
                Older
              </Button>
              <span className="text-xs text-muted-foreground">
                {page.data.total === 0 ? "" : `${filter.offset + 1}–${filter.offset + shown} of ${page.data.total}`}
                {page.data.truncated ? " (the newest part of the log; older events are in the file)" : ""}
              </span>
            </div>
          </>
        ) : null}
        <AuditGuide />
      </PanelBody>
    </Panel>
  );
}
