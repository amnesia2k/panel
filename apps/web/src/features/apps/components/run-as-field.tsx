import { useQuery } from "@tanstack/react-query";
import { SelectField } from "@/components/ui/select";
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

  if (accounts.isPending) {
    return (
      <SelectField
        label="Runs as"
        className="max-w-sm"
        value=""
        options={[]}
        placeholder="Reading the server's accounts…"
        disabled
        onChange={onChange}
      />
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
    <SelectField
      label="Runs as"
      mono
      className="max-w-sm"
      value={value}
      options={accounts.data.map((account) => ({
        value: account.name,
        label: account.name,
        detail: account.admin ? "admin" : undefined,
      }))}
      disabled={disabled}
      hint={`${HINT} Need a separate one, like deploy? Create it on the server first.`}
      error={error}
      onChange={onChange}
    />
  );
}
