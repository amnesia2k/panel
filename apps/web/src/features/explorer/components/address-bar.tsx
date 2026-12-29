import { useId, useRef, useState, type KeyboardEvent } from "react";
import { applyCompletion, splitTyped, type CompletionMatch } from "../completion";
import { explorerApi, type Mode } from "../explorer-api";
import { resolvePath, type Homes } from "../paths";

interface AddressBarProps {
  path: string;
  home: string;
  homes: Homes;
  mode: Mode;
  onNavigate: (path: string) => void;
  /** Lets the page focus it (Ctrl+L, /). */
  inputRef?: React.RefObject<HTMLInputElement | null>;
}

/** The longest list of Tab choices shown under the bar. */
const MAX_CHOICES = 40;

/**
 * Type a path as you would after `cd`: /etc/nginx, ~, ~bob, .., or a name
 * inside this folder. Tab completes like bash; Enter goes there.
 */
export function AddressBar({ path, home, homes, mode, onNavigate, inputRef }: AddressBarProps) {
  const [typed, setTyped] = useState(path);
  const [choices, setChoices] = useState<CompletionMatch[]>([]);
  const [error, setError] = useState<string>();
  const local = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? local;
  const errorId = useId();

  // A new folder (a click, Back) replaces what was typed, as in a browser.
  const [shown, setShown] = useState(path);
  if (shown !== path) {
    setShown(path);
    setTyped(path);
    setChoices([]);
    setError(undefined);
  }

  const complete = async () => {
    const { head, prefix } = splitTyped(typed);
    const dir = head === "" ? { ok: true as const, path } : resolvePath(head, path, home, homes);
    if (!dir.ok) {
      setError(dir.error);
      return;
    }
    try {
      const result = await explorerApi.complete(`${dir.path === "/" ? "" : dir.path}/${prefix}`, mode);
      const next = applyCompletion(typed, result.matches, result.common);
      setTyped(next.value);
      setChoices(next.choices.slice(0, MAX_CHOICES));
      setError(result.matches.length === 0 ? "Nothing here starts with that." : undefined);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Couldn't complete that.");
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Tab" && !event.shiftKey && typed !== "") {
      event.preventDefault();
      void complete();
      return;
    }
    if (event.key === "Escape") {
      setTyped(path);
      setChoices([]);
      setError(undefined);
      ref.current?.blur();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const target = resolvePath(typed, path, home, homes);
      if (!target.ok) {
        setError(target.error);
        return;
      }
      setChoices([]);
      onNavigate(target.path);
    }
  };

  // A floor wide enough to read a path: on a phone the buttons after it wrap to the next line instead.
  return (
    <div className="flex min-w-56 flex-1 flex-col gap-1">
      <label className="sr-only" htmlFor={`${errorId}-input`}>
        Path
      </label>
      <input
        id={`${errorId}-input`}
        ref={ref}
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value);
          setChoices([]);
          setError(undefined);
        }}
        onKeyDown={onKeyDown}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        aria-describedby={error ? errorId : undefined}
        aria-invalid={error ? true : undefined}
        placeholder="/etc/nginx, ~, .., or a name here (Tab completes)"
        className="h-9 w-full min-w-0 rounded-md border border-input bg-surface px-3 font-mono text-sm aria-invalid:border-danger"
      />
      {error ? (
        <p id={errorId} className="text-xs text-danger">
          {error}
        </p>
      ) : null}
      {choices.length > 0 ? (
        <ul aria-label="Matches" className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-muted-foreground">
          {choices.map((c) => (
            <li key={c.name}>
              <button
                type="button"
                className="hover:text-foreground hover:underline"
                onClick={() => {
                  const { head } = splitTyped(typed);
                  setTyped(head + c.name + (c.dir ? "/" : ""));
                  setChoices([]);
                  ref.current?.focus();
                }}
              >
                {c.name}
                {c.dir ? "/" : ""}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
