import { Eye, EyeOff, Wand2 } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { generatePassword, PASSWORD_MAX, passwordStrength, type Strength } from "../password";

const STRENGTH: Record<Strength, { label: string; bars: number; className: string }> = {
  "too-short": { label: "Too short", bars: 1, className: "bg-danger" },
  weak: { label: "Weak", bars: 1, className: "bg-danger" },
  fair: { label: "Fair", bars: 2, className: "bg-amber-strong" },
  strong: { label: "Strong", bars: 3, className: "bg-signal-strong" },
};

interface PasswordFieldProps {
  label: string;
  value: string;
  hint?: string;
  error?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}

/**
 * A new account's password: shown or hidden, a generator, and a strength
 * guide. Never trimmed: a space the person typed is part of the password.
 */
export function PasswordField({ label, value, hint, error, disabled, onChange }: PasswordFieldProps) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const strength = value === "" ? undefined : STRENGTH[passwordStrength(value)];
  const describedBy = [hint ? `${id}-hint` : undefined, strength ? `${id}-strength` : undefined, error ? `${id}-error` : undefined]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <div className="flex max-w-md gap-2">
        <input
          id={id}
          type={visible ? "text" : "password"}
          autoComplete="new-password"
          spellCheck={false}
          maxLength={PASSWORD_MAX}
          value={value}
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
          onChange={(event) => onChange(event.target.value)}
          className="h-10 min-w-0 flex-1 rounded-md border border-border bg-surface px-3 font-mono text-sm aria-invalid:border-danger disabled:cursor-not-allowed disabled:opacity-60"
        />
        <Button variant="outline" size="icon" disabled={disabled} onClick={() => setVisible((v) => !v)} aria-label={visible ? "Hide password" : "Show password"}>
          {visible ? <EyeOff aria-hidden className="h-4 w-4" /> : <Eye aria-hidden className="h-4 w-4" />}
        </Button>
        <Button
          variant="outline"
          disabled={disabled}
          onClick={() => {
            onChange(generatePassword());
            // A generated password is no use unless it can be copied down.
            setVisible(true);
          }}
        >
          <Wand2 aria-hidden className="h-4 w-4" />
          Generate
        </Button>
      </div>
      {strength ? (
        <div id={`${id}-strength`} className="flex max-w-md items-center gap-2" aria-live="polite">
          <div aria-hidden className="flex flex-1 gap-1">
            {[1, 2, 3].map((bar) => (
              <span key={bar} className={cn("h-1.5 flex-1 rounded-full", bar <= strength.bars ? strength.className : "bg-muted")} />
            ))}
          </div>
          <span className="w-16 text-xs text-muted-foreground">{strength.label}</span>
        </div>
      ) : null}
      {hint ? (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${id}-error`} className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
