import { useId } from "react";
import { SelectField } from "@/components/ui/select";
import { TextField } from "@/components/ui/text-field";
import type { FieldValue } from "../recipe-form";
import type { RecipeInput } from "../setup-contracts";
import { PasswordField } from "./password-field";
import { SshKeyGuide } from "../guides/ssh-key-guide";

interface RecipeFieldProps {
  input: RecipeInput;
  value: FieldValue;
  error?: string;
  disabled?: boolean;
  /** The form's username, for the SSH key guide's login command. */
  username?: string;
  /** Shown in an empty text field: what the server uses when it stays empty. */
  placeholder?: string;
  onChange: (value: FieldValue) => void;
}

/** Examples shown in the empty one-per-line fields. */
const LINE_PLACEHOLDERS: Record<string, string> = {
  aliases: "ll=ls -alF\ngs=git status",
  envvars: "NODE_ENV=production",
  paths: "~/bin\n/opt/tools/bin",
};

/** Time zones the browser knows, for the time-zone field's suggestions. */
const TIME_ZONES: readonly string[] = (() => {
  try {
    return ["UTC", ...Intl.supportedValuesOf("timeZone").filter((zone) => zone !== "UTC")];
  } catch {
    return ["UTC"];
  }
})();

/** One recipe input, drawn by its type. Every type maps to a plain control. */
export function RecipeField({ input, value, error, disabled, username, placeholder, onChange }: RecipeFieldProps) {
  const id = useId();
  const hint = input.help || undefined;

  switch (input.type) {
    case "bool":
      return (
        <div className="flex flex-col gap-1">
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 accent-signal-strong"
              checked={value === true}
              disabled={disabled}
              aria-describedby={hint ? `${id}-hint` : undefined}
              onChange={(event) => onChange(event.target.checked)}
            />
            <span className="font-medium">{input.label}</span>
          </label>
          {hint ? (
            <p id={`${id}-hint`} className="ml-7 text-xs text-muted-foreground">
              {hint}
            </p>
          ) : null}
          {error ? <p className="ml-7 text-xs text-danger">{error}</p> : null}
        </div>
      );
    case "choice":
      return (
        <SelectField
          label={input.label}
          value={typeof value === "string" ? value : ""}
          options={(input.options ?? []).map((option) => ({ value: option, label: option }))}
          disabled={disabled}
          hint={hint}
          error={error}
          onChange={onChange}
        />
      );
    case "choices": {
      const selected = Array.isArray(value) ? value : [];
      const toggle = (option: string, on: boolean) =>
        onChange(on ? [...selected, option] : selected.filter((item) => item !== option));
      return (
        <fieldset className="flex flex-col gap-1.5" aria-invalid={error ? true : undefined}>
          <legend className="mb-1.5 text-sm font-medium">{input.label}</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            {(input.options ?? []).map((option) => (
              <label key={option} className="flex items-center gap-2 font-mono text-sm">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-signal-strong"
                  checked={selected.includes(option)}
                  disabled={disabled}
                  onChange={(event) => toggle(option, event.target.checked)}
                />
                {option}
              </label>
            ))}
          </div>
          {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
          {error ? <p className="text-xs text-danger">{error}</p> : null}
        </fieldset>
      );
    }
    case "port":
    case "integer":
      return (
        <TextField
          label={input.label}
          inputMode="numeric"
          className="max-w-40 font-mono"
          value={typeof value === "string" ? value : ""}
          disabled={disabled}
          hint={rangeHint(input, hint)}
          error={error}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case "password":
      return (
        <PasswordField
          label={input.label}
          value={typeof value === "string" ? value : ""}
          hint={hint}
          error={error}
          disabled={disabled}
          onChange={onChange}
        />
      );
    case "sshkey":
      return (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="text-sm font-medium">
            {input.label}
          </label>
          <textarea
            id={id}
            rows={3}
            spellCheck={false}
            autoCapitalize="none"
            autoComplete="off"
            placeholder="ssh-ed25519 AAAA… you@laptop"
            value={typeof value === "string" ? value : ""}
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            aria-describedby={hint ? `${id}-hint` : undefined}
            onChange={(event) => onChange(event.target.value)}
            className="rounded-md border border-input bg-surface px-3 py-2 font-mono text-xs break-all aria-invalid:border-danger disabled:cursor-not-allowed disabled:opacity-60"
          />
          {hint ? (
            <p id={`${id}-hint`} className="text-xs text-muted-foreground">
              {hint}
            </p>
          ) : null}
          {error ? <p className="text-xs text-danger">{error}</p> : null}
          <SshKeyGuide username={username} />
        </div>
      );
    case "aliases":
    case "envvars":
    case "paths":
      // One entry per line; the helper checks each line.
      return (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={id} className="text-sm font-medium">
            {input.label}
          </label>
          <textarea
            id={id}
            rows={4}
            spellCheck={false}
            autoCapitalize="none"
            autoComplete="off"
            placeholder={LINE_PLACEHOLDERS[input.type]}
            value={typeof value === "string" ? value : ""}
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            aria-describedby={hint ? `${id}-hint` : undefined}
            onChange={(event) => onChange(event.target.value)}
            className="max-w-xl rounded-md border border-input bg-surface px-3 py-2 font-mono text-xs aria-invalid:border-danger disabled:cursor-not-allowed disabled:opacity-60"
          />
          {hint ? (
            <p id={`${id}-hint`} className="text-xs text-muted-foreground">
              {hint}
            </p>
          ) : null}
          {error ? <p className="text-xs text-danger">{error}</p> : null}
        </div>
      );
    case "command":
      return (
        <TextField
          label={input.label}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          className="max-w-xl font-mono"
          value={typeof value === "string" ? value : ""}
          disabled={disabled}
          hint={hint}
          error={error}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case "secret":
      // A token: hidden as it is typed, never filled in again by the browser.
      return (
        <TextField
          label={input.label}
          type="password"
          autoComplete="off"
          spellCheck={false}
          className="max-w-xl font-mono"
          value={typeof value === "string" ? value : ""}
          disabled={disabled}
          hint={hint}
          error={error}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    case "timezone":
      return (
        <>
          <TextField
            label={input.label}
            list={`${id}-zones`}
            autoComplete="off"
            spellCheck={false}
            className="max-w-sm font-mono"
            value={typeof value === "string" ? value : ""}
            disabled={disabled}
            hint={hint}
            error={error}
            onChange={(event) => onChange(event.target.value)}
          />
          <datalist id={`${id}-zones`}>
            {TIME_ZONES.map((zone) => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
        </>
      );
    case "person":
    case "email":
      // Names and addresses are read as prose, not as code.
      return (
        <TextField
          label={input.label}
          type={input.type === "email" ? "email" : "text"}
          autoComplete={input.type === "email" ? "email" : "name"}
          className="max-w-sm"
          value={typeof value === "string" ? value : ""}
          disabled={disabled}
          hint={hint}
          error={error}
          onChange={(event) => onChange(event.target.value)}
        />
      );
    default:
      return (
        <TextField
          label={input.label}
          placeholder={placeholder}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          className="max-w-sm font-mono"
          value={typeof value === "string" ? value : ""}
          disabled={disabled}
          hint={hint}
          error={error}
          onChange={(event) => onChange(event.target.value)}
        />
      );
  }
}

function rangeHint(input: RecipeInput, help: string | undefined): string | undefined {
  const range =
    input.min !== undefined && input.max !== undefined
      ? `${input.min} to ${input.max}`
      : input.type === "port"
        ? "1 to 65535"
        : undefined;
  if (!range) return help;
  return help ? `${help} (${range})` : range;
}
