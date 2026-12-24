import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { TextField } from "@/components/ui/text-field";
import { accountsQueryOptions } from "../apps-hooks";

interface RunAsFieldProps {
  value: string;
  onChange: (user: string) => void;
  disabled: boolean;
  error: string | undefined;
}

const HINT = "The account that owns the files and runs the app. Your code never runs as root.";

/**
 * "Runs as": a choice of the server's people accounts. If they can't be
 * read, or there are none yet, it falls back to typing a name.
 */
export function RunAsField({ value, onChange, disabled, error }: RunAsFieldProps) {
  const accounts = useQuery(accountsQueryOptions());
  const id = useId();

  if (accounts.isPending) {
    return (
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Runs as
        <select disabled className="h-10 max-w-sm rounded-md border border-border bg-surface px-3 text-sm font-normal opacity-60">
          <option>Reading the server's accounts…</option>
        </select>
      </label>
    );
  }
  if (accounts.isError || accounts.data.length === 0) {
    return (
      <TextField
        label="Runs as"
        className="max-w-sm font-mono"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={value}
        disabled={disabled}
        hint={
          accounts.isError
            ? `${HINT} The list of accounts couldn't be read, so type the name.`
            : `${HINT} This server has no account besides root yet: create one in Server setup › Admin user first.`
        }
        error={error}
        onChange={(event) => onChange(event.target.value.trim())}
      />
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        Runs as
      </label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-hint`}
        onChange={(event) => onChange(event.target.value)}
        className="h-10 max-w-sm rounded-md border border-border bg-surface px-3 font-mono text-sm aria-invalid:border-danger disabled:cursor-not-allowed disabled:opacity-60"
      >
        {accounts.data.map((account) => (
          <option key={account.name} value={account.name}>
            {account.name}
            {account.admin ? " (admin)" : ""}
          </option>
        ))}
      </select>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {HINT} Need a separate one, like deploy? Create it on the server first.
      </p>
      {error ? <p className="text-xs text-danger">{error}</p> : null}
    </div>
  );
}
