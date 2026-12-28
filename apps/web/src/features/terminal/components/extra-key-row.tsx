import { cn } from "@/lib/cn";
import { EXTRA_KEY_LABEL, EXTRA_KEYS, extraKeySequence, NO_MODIFIERS, type ExtraKey, type Modifiers } from "../extra-keys";

interface ExtraKeyRowProps {
  modifiers: Modifiers;
  /** Read at each tap: vim switches the arrows to application mode. */
  applicationCursor: () => boolean;
  onModifiers: (modifiers: Modifiers) => void;
  onSend: (sequence: string) => void;
}

/**
 * Keys a phone keyboard lacks, above it. Ctrl and Alt stay down for the
 * next key, from this row or from the phone's keyboard.
 */
export function ExtraKeyRow({ modifiers, applicationCursor, onModifiers, onSend }: ExtraKeyRowProps) {
  const press = (key: ExtraKey) => {
    if (key === "ctrl" || key === "alt") {
      onModifiers({ ...modifiers, [key]: !modifiers[key] });
      return;
    }
    onSend(extraKeySequence(key, modifiers, applicationCursor()));
    if (modifiers.ctrl || modifiers.alt) onModifiers(NO_MODIFIERS);
  };
  return (
    <div role="toolbar" aria-label="Extra keys" className="flex shrink-0 gap-1 overflow-x-auto border-t border-border bg-surface px-1 py-1">
      {EXTRA_KEYS.map((key) => {
        const isModifier = key === "ctrl" || key === "alt";
        const isOn = isModifier && modifiers[key];
        return (
          <button
            key={key}
            type="button"
            // Keeps the phone keyboard open: the terminal keeps focus.
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => press(key)}
            aria-pressed={isModifier ? isOn : undefined}
            className={cn(
              "h-9 min-w-10 shrink-0 rounded-md border border-border px-2 font-mono text-sm",
              isOn ? "border-signal-strong bg-signal-soft text-signal-strong" : "bg-background",
            )}
          >
            {EXTRA_KEY_LABEL[key]}
          </button>
        );
      })}
    </div>
  );
}
