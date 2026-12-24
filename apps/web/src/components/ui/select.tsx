import { Check, ChevronDown } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { matchIndex, nextIndex } from "./select-navigation";

export interface SelectOption {
  value: string;
  label: string;
  /** A short tag after the label, like "admin" or "default". */
  detail?: string;
}

type SelectSize = "sm" | "md";

interface SelectProps {
  value: string;
  onChange: (value: string) => void;
  options: readonly SelectOption[];
  /** Shown when the value matches no option. */
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  /** Monospace labels, for names a server printed (accounts, branches). */
  mono?: boolean;
  size?: SelectSize;
  /** Sizes the wrapper, e.g. max-w-sm. */
  className?: string;
  id?: string;
  "aria-describedby"?: string;
  "aria-label"?: string;
}

const TRIGGER_SIZE: Record<SelectSize, string> = {
  sm: "h-8 px-2.5",
  md: "h-10 px-3",
};

/** How long type-ahead keeps adding letters to one search, as native selects do. */
const TYPEAHEAD_RESET_MS = 500;
/** The list's max height (max-h-64) plus its gap: less room below than this opens it upward. */
const LIST_SPACE_PX = 272;

/**
 * The one dropdown, replacing the browser's <select>, whose open list can't
 * be styled and looked out of place. It follows the WAI-ARIA select-only
 * combobox pattern: focus stays on the button, the highlighted option is
 * announced through aria-activedescendant, and the keyboard works like a
 * native select (arrows, Home/End, Enter/Space, Escape, type-ahead).
 */
export function Select({
  value,
  onChange,
  options,
  placeholder = "Choose…",
  disabled,
  invalid,
  mono,
  size = "md",
  className,
  id,
  "aria-describedby": describedBy,
  "aria-label": ariaLabel,
}: SelectProps) {
  const ownId = useId();
  const triggerId = id ?? ownId;
  const listId = `${triggerId}-list`;
  const wrapperRef = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [upward, setUpward] = useState(false);

  const selectedIndex = options.findIndex((option) => option.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;
  const optionId = (index: number) => `${triggerId}-option-${index}`;

  const openList = (highlight = selectedIndex) => {
    if (disabled || options.length === 0) return;
    const rect = wrapperRef.current?.getBoundingClientRect();
    if (rect) {
      const below = window.innerHeight - rect.bottom;
      setUpward(below < LIST_SPACE_PX && rect.top > below);
    }
    setActive(highlight >= 0 ? highlight : 0);
    setOpen(true);
  };

  const choose = (index: number) => {
    const option = options[index];
    if (option && option.value !== value) onChange(option.value);
    setOpen(false);
  };

  // A click anywhere outside closes the list without choosing.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  // Keep the highlighted option in view while arrowing through a long list.
  useEffect(() => {
    if (!open || active < 0) return;
    document.getElementById(optionId(active))?.scrollIntoView({ block: "nearest" });
    // optionId only depends on triggerId, which never changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, active]);

  const typeAhead = (key: string): number | null => {
    const now = Date.now();
    const text = now - typed.current.at > TYPEAHEAD_RESET_MS ? key : typed.current.text + key;
    typed.current = { text, at: now };
    const from = open ? active : selectedIndex;
    return matchIndex(
      options.map((option) => option.label),
      text,
      from,
    );
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const { key } = event;
    if (key.length === 1 && key !== " " && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const match = typeAhead(key);
      if (match === null) return;
      event.preventDefault();
      // Closed, typing picks straight away, like a native select.
      if (open) setActive(match);
      else choose(match);
      return;
    }
    if (!open) {
      if (key === "ArrowDown" || key === "ArrowUp" || key === "Enter" || key === " ") {
        event.preventDefault();
        openList();
      }
      return;
    }
    if (key === "Escape") {
      event.preventDefault();
      setOpen(false);
    } else if (key === "Enter" || key === " ") {
      event.preventDefault();
      choose(active);
    } else if (key === "Tab") {
      setOpen(false);
    } else {
      const next = nextIndex(key, active, options.length);
      if (next === null) return;
      event.preventDefault();
      setActive(next);
    }
  };

  return (
    <div ref={wrapperRef} className={cn("relative w-full", className)}>
      <button
        type="button"
        id={triggerId}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={describedBy}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
        className={cn(
          "flex w-full items-center gap-2 rounded-md border border-border bg-surface text-left text-sm transition-colors",
          "hover:border-muted-foreground/50 aria-expanded:border-signal-strong aria-invalid:border-danger",
          "disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-border",
          TRIGGER_SIZE[size],
        )}
      >
        <span className={cn("min-w-0 flex-1 truncate", mono && "font-mono", !selected && "text-muted-foreground")}>
          {selected ? selected.label : placeholder}
        </span>
        {selected?.detail ? <DetailTag>{selected.detail}</DetailTag> : null}
        <ChevronDown
          aria-hidden
          className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")}
        />
      </button>
      {open ? (
        <ul
          id={listId}
          role="listbox"
          aria-labelledby={triggerId}
          tabIndex={-1}
          className={cn(
            "absolute left-0 z-50 max-h-64 w-full min-w-max overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-xl",
            upward ? "bottom-full mb-1.5" : "top-full mt-1.5",
          )}
        >
          {options.map((option, index) => {
            const isSelected = index === selectedIndex;
            return (
              <li
                key={option.value}
                id={optionId(index)}
                role="option"
                aria-selected={isSelected}
                onPointerMove={() => setActive(index)}
                // Keep focus on the button so the keyboard still drives the list.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(index)}
                className={cn(
                  "flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-sm",
                  index === active && "bg-muted",
                  isSelected && "font-medium text-signal-strong",
                )}
              >
                <span className={cn("min-w-0 flex-1 truncate", mono && "font-mono")}>{option.label}</span>
                {option.detail ? <DetailTag>{option.detail}</DetailTag> : null}
                <Check aria-hidden className={cn("h-4 w-4 shrink-0", isSelected ? "opacity-100" : "opacity-0")} />
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function DetailTag({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 rounded bg-signal-soft px-1.5 py-0.5 font-sans text-[11px] font-medium text-signal-strong">
      {children}
    </span>
  );
}

interface SelectFieldProps extends Omit<SelectProps, "id" | "invalid" | "aria-describedby" | "aria-label"> {
  label: string;
  hint?: ReactNode;
  error?: string;
}

/** A labelled Select with its hint and error wired up, matching TextField. */
export function SelectField({ label, hint, error, className, ...props }: SelectFieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const describedBy = [error ? errorId : undefined, hint ? hintId : undefined].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <Select id={id} invalid={Boolean(error)} aria-describedby={describedBy} className={className} {...props} />
      {hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
