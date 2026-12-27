import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TextField } from "@/components/ui/text-field";
import { ttlFromDraft } from "../nosql-format";

/** One input in a change form. ttl offers keep (when allowed), never, or seconds. */
export interface FormField {
  name: string;
  label: string;
  kind: "text" | "textarea" | "number" | "ttl";
  initial?: string;
  hint?: string;
  /** ttl: offer "keep the current expiry" (editing an existing key). */
  allowKeep?: boolean;
}

function initialValue(field: FormField): string {
  if (field.initial !== undefined) return field.initial;
  if (field.kind === "ttl") return field.allowKeep ? "keep" : "none";
  return "";
}

/**
 * The first step of a key or item change: what to change, typed. The
 * second step is ChangeDialog, which shows the exact command before it runs.
 */
export function ChangeFormDialog({
  title,
  description,
  fields,
  problem,
  onNext,
  onCancel,
}: {
  title: string;
  description?: string;
  fields: FormField[];
  /** Says why the values can't be sent yet; undefined when they can. */
  problem?: (values: Record<string, string>) => string | undefined;
  onNext: (values: Record<string, string>) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((f) => [f.name, initialValue(f)])));
  const set = (name: string, value: string) => setValues((previous) => ({ ...previous, [name]: value }));
  const ttlProblem = fields.some((f) => f.kind === "ttl" && ttlFromDraft(values[f.name] ?? "") === undefined)
    ? "The expiry is a whole number of seconds, at least 1."
    : undefined;
  const blocked = ttlProblem ?? problem?.(values);

  return (
    <Dialog
      open
      size="lg"
      onClose={onCancel}
      title={title}
      {...(description ? { description } : {})}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={blocked !== undefined} onClick={() => onNext(values)}>
            Review the change
          </Button>
        </>
      }
    >
      <div className="flex max-h-[60vh] flex-col gap-4 overflow-auto pr-1">
        {fields.map((field) => {
          const value = values[field.name] ?? "";
          if (field.kind === "textarea") {
            return (
              <label key={field.name} className="flex flex-col gap-1.5 text-sm">
                <span className="font-medium">{field.label}</span>
                <textarea
                  value={value}
                  onChange={(e) => set(field.name, e.target.value)}
                  rows={Math.min(14, Math.max(3, value.split("\n").length))}
                  spellCheck={false}
                  className="rounded-md border border-input bg-surface px-3 py-2 font-mono text-xs"
                />
                {field.hint ? <span className="text-xs text-muted-foreground">{field.hint}</span> : null}
              </label>
            );
          }
          if (field.kind === "ttl") {
            const mode = value === "keep" || value === "none" ? value : "seconds";
            return (
              <fieldset key={field.name} className="flex flex-col gap-2 text-sm">
                <legend className="mb-1 font-medium">{field.label}</legend>
                <div className="flex flex-wrap items-center gap-3">
                  {field.allowKeep ? (
                    <label className="flex items-center gap-1.5">
                      <input type="radio" checked={mode === "keep"} onChange={() => set(field.name, "keep")} />
                      Keep as it is
                    </label>
                  ) : null}
                  <label className="flex items-center gap-1.5">
                    <input type="radio" checked={mode === "none"} onChange={() => set(field.name, "none")} />
                    Never expires
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input type="radio" checked={mode === "seconds"} onChange={() => set(field.name, "3600")} />
                    Expires in
                  </label>
                  {mode === "seconds" ? (
                    <span className="flex items-center gap-1.5">
                      <input
                        aria-label="Seconds"
                        inputMode="numeric"
                        value={value}
                        onChange={(e) => set(field.name, e.target.value)}
                        className="h-8 w-28 rounded-md border border-input bg-surface px-2 font-mono text-sm"
                      />
                      seconds
                    </span>
                  ) : null}
                </div>
                {field.hint ? <span className="text-xs text-muted-foreground">{field.hint}</span> : null}
              </fieldset>
            );
          }
          return (
            <TextField
              key={field.name}
              label={field.label}
              value={value}
              onChange={(e) => set(field.name, e.target.value)}
              {...(field.kind === "number" ? { inputMode: "decimal" as const } : {})}
              {...(field.hint ? { hint: field.hint } : {})}
              spellCheck={false}
              autoComplete="off"
            />
          );
        })}
        {blocked ? <p className="text-xs text-danger">{blocked}</p> : null}
      </div>
    </Dialog>
  );
}
