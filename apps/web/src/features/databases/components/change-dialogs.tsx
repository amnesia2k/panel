import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { InlineError } from "@/components/ui/inline-error";
import { LoadingState } from "@/components/ui/state-panels";
import { TextField } from "@/components/ui/text-field";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useWithPassword } from "@/features/auth/use-with-password";
import type { AppliedChange, Cell, ChangePreview, TableInfo } from "../databases-contracts";
import { cellText, confirmFromError } from "../databases-format";

/**
 * Shows the exact statement or command a change will run, then runs it
 * after the password (and the name, if the API says it is destructive).
 * Rows, keys and documents each pass their own preview and apply calls.
 */
export function ChangeDialog({
  previewKey,
  loadPreview,
  apply,
  title,
  actionLabel = "Save",
  danger = false,
  onDone,
  onCancel,
}: {
  /** Identifies the change, so its preview isn't mixed up with another's. */
  previewKey: readonly unknown[];
  loadPreview: () => Promise<ChangePreview>;
  /** confirm: the name typed after the API asked for it. */
  apply: (confirm: string | undefined) => Promise<AppliedChange>;
  title: string;
  actionLabel?: string;
  danger?: boolean;
  onDone: (rowsChanged: number) => void;
  onCancel: () => void;
}) {
  const preview = useQuery({
    queryKey: ["databases", "change-preview", ...previewKey],
    queryFn: loadPreview,
    gcTime: 0,
    retry: false,
  });
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState<{ reason: string; confirmName: string }>();
  const [typed, setTyped] = useState("");
  const password = useWithPassword(setError);

  const save = () => {
    setError(undefined);
    void password.run(async () => {
      setSaving(true);
      try {
        const result = await apply(confirm ? typed.trim() : undefined);
        onDone(result.rowsChanged);
      } catch (e: unknown) {
        const needed = confirmFromError(e);
        if (needed) {
          setConfirm(needed);
          return;
        }
        throw e;
      } finally {
        setSaving(false);
      }
    });
  };

  return (
    <>
      <Dialog
        open
        size="lg"
        onClose={onCancel}
        title={title}
        description="This is exactly what will run. There is no undo once it's saved."
        footer={
          <>
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              variant={danger || confirm ? "danger" : "primary"}
              onClick={save}
              isPending={saving}
              pendingLabel="Saving…"
              disabled={!preview.data || (confirm !== undefined && typed.trim() !== confirm.confirmName)}
            >
              {actionLabel}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          {preview.isPending ? <LoadingState label="Building the statement…" /> : null}
          {preview.isError ? <InlineError>{preview.error.message}</InlineError> : null}
          {preview.data ? (
            <pre className="max-h-72 overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap break-all">{preview.data.statement}</pre>
          ) : null}
          {preview.data?.destructive && !confirm ? (
            <p className="rounded-md bg-danger-soft p-3 text-sm">{preview.data.reason}</p>
          ) : null}
          {confirm ? (
            <div className="flex flex-col gap-2 rounded-md bg-danger-soft p-3 text-sm">
              <p>{confirm.reason}</p>
              <TextField label={`Type ${confirm.confirmName} to confirm`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
            </div>
          ) : null}
          {error ? <InlineError>{error}</InlineError> : null}
        </div>
      </Dialog>
      <ReauthDialog open={password.asking} action="change data in this database" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </>
  );
}

/** The value typed for one column: text, or NULL. */
interface CellDraft {
  text: string;
  isNull: boolean;
}

function draftOf(value: Cell): CellDraft {
  return value === null ? { text: "", isNull: true } : { text: cellText(value), isNull: false };
}

function CellInput({ label, draft, nullable, onChange }: { label: string; draft: CellDraft; nullable: boolean; onChange: (draft: CellDraft) => void }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="font-mono text-sm font-medium">{label}</span>
      <textarea
        aria-label={label}
        value={draft.text}
        disabled={draft.isNull}
        onChange={(e) => onChange({ ...draft, text: e.target.value })}
        rows={Math.min(8, Math.max(1, draft.text.split("\n").length))}
        className="min-h-9 rounded-md border border-input bg-surface px-3 py-2 font-mono text-xs disabled:opacity-50"
      />
      {nullable ? (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" checked={draft.isNull} onChange={(e) => onChange({ ...draft, isNull: e.target.checked })} />
          NULL (no value)
        </label>
      ) : null}
    </div>
  );
}

/** Edits one cell; the change itself is previewed by ChangeDialog. */
export function CellEditDialog({
  column,
  value,
  nullable,
  onNext,
  onCancel,
}: {
  column: string;
  value: Cell;
  nullable: boolean;
  onNext: (value: Cell) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState<CellDraft>(draftOf(value));
  return (
    <Dialog
      open
      size="lg"
      onClose={onCancel}
      title={`Edit ${column}`}
      description="Values are sent as text; the database turns them into the column's type."
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button onClick={() => onNext(draft.isNull ? null : draft.text)}>Review the change</Button>
        </>
      }
    >
      <CellInput label={column} draft={draft} nullable={nullable} onChange={setDraft} />
    </Dialog>
  );
}

/** A new row: every column, left empty to take its default. */
export function InsertRowDialog({ info, onNext, onCancel }: { info: TableInfo; onNext: (values: { column: string; cellValue: Cell }[]) => void; onCancel: () => void }) {
  const [drafts, setDrafts] = useState<Record<string, CellDraft & { useDefault: boolean }>>(() =>
    Object.fromEntries(info.columns.map((c) => [c.name, { text: "", isNull: false, useDefault: true }])),
  );
  const values = info.columns.flatMap((c) => {
    const draft = drafts[c.name];
    if (!draft || draft.useDefault) return [];
    return [{ column: c.name, cellValue: draft.isNull ? null : draft.text }];
  });
  return (
    <Dialog
      open
      size="lg"
      onClose={onCancel}
      title={`New row in ${info.ref.table}`}
      description="Columns left on Default get the table's default (an id the database counts up, a timestamp, or NULL)."
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button onClick={() => onNext(values)}>Review the change</Button>
        </>
      }
    >
      <div className="flex max-h-[60vh] flex-col gap-4 overflow-auto pr-1">
        {info.columns.map((c) => {
          const draft = drafts[c.name] ?? { text: "", isNull: false, useDefault: true };
          return (
            <div key={c.name} className="flex flex-col gap-1">
              <label className="flex items-center gap-2 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={draft.useDefault}
                  onChange={(e) => setDrafts({ ...drafts, [c.name]: { ...draft, useDefault: e.target.checked } })}
                />
                Default{c.defaultValue ? ` (${c.defaultValue})` : ""} · {c.type}
              </label>
              {draft.useDefault ? (
                <span className="font-mono text-sm">{c.name}</span>
              ) : (
                <CellInput
                  label={c.name}
                  draft={draft}
                  nullable={c.nullable}
                  onChange={(next) => setDrafts({ ...drafts, [c.name]: { ...draft, ...next } })}
                />
              )}
            </div>
          );
        })}
      </div>
    </Dialog>
  );
}

/** Asks for the database's name before a destructive statement from the Query tab. */
export function TypeToConfirmDialog({
  reason,
  confirmName,
  onConfirm,
  onCancel,
}: {
  reason: string;
  confirmName: string;
  onConfirm: (typed: string) => void;
  onCancel: () => void;
}) {
  const [typed, setTyped] = useState("");
  return (
    <Dialog
      open
      size="sm"
      onClose={onCancel}
      title="This can't be undone"
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="danger" disabled={typed.trim() !== confirmName} onClick={() => onConfirm(typed.trim())}>
            Run it
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        <p>{reason}</p>
        <p className="text-muted-foreground">Take a dump first if you might want the data back.</p>
        <TextField label={`Type ${confirmName} to confirm`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoFocus />
      </div>
    </Dialog>
  );
}
