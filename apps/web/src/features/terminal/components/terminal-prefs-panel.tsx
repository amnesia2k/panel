import { Link } from "@tanstack/react-router";
import { useId, type ReactNode } from "react";
import {
  CURSOR_STYLES,
  MAX_FONT_SIZE,
  MAX_SCROLLBACK,
  MIN_FONT_SIZE,
  MIN_SCROLLBACK,
  TERMINAL_FONT_LABEL,
  TERMINAL_FONTS,
  TERMINAL_THEMES,
  clampFontSize,
  type TerminalPrefs,
} from "../terminal-prefs";
import { TERMINAL_THEME_LABEL } from "../terminal-themes";

interface TerminalPrefsPanelProps {
  prefs: TerminalPrefs;
  onChange: (prefs: TerminalPrefs) => void;
}

const FIELD = "h-9 rounded-md border border-input bg-surface px-2 text-sm";

/** Font, size, colours, cursor and scrollback, remembered by this browser only. */
export function TerminalPrefsPanel({ prefs, onChange }: TerminalPrefsPanelProps) {
  const set = <K extends keyof TerminalPrefs>(key: K, value: TerminalPrefs[K]) => onChange({ ...prefs, [key]: value });
  return (
    <div className="grid gap-3 rounded-lg border border-border bg-surface p-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
      <Field label="Font">
        {(id) => (
          <select id={id} className={FIELD} value={prefs.font} onChange={(e) => set("font", e.target.value as TerminalPrefs["font"])}>
            {TERMINAL_FONTS.map((font) => (
              <option key={font} value={font}>
                {TERMINAL_FONT_LABEL[font]}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label={`Size (${MIN_FONT_SIZE}–${MAX_FONT_SIZE} px; pinch on a phone)`}>
        {(id) => (
          <input
            id={id}
            type="number"
            min={MIN_FONT_SIZE}
            max={MAX_FONT_SIZE}
            className={FIELD}
            value={prefs.fontSize}
            onChange={(e) => set("fontSize", clampFontSize(Number(e.target.value)))}
          />
        )}
      </Field>
      <Field label="Colours">
        {(id) => (
          <select id={id} className={FIELD} value={prefs.theme} onChange={(e) => set("theme", e.target.value as TerminalPrefs["theme"])}>
            {TERMINAL_THEMES.map((theme) => (
              <option key={theme} value={theme}>
                {TERMINAL_THEME_LABEL[theme]}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Cursor">
        {(id) => (
          <div className="flex items-center gap-3">
            <select id={id} className={FIELD} value={prefs.cursorStyle} onChange={(e) => set("cursorStyle", e.target.value as TerminalPrefs["cursorStyle"])}>
              {CURSOR_STYLES.map((style) => (
                <option key={style} value={style}>
                  {style.charAt(0).toUpperCase() + style.slice(1)}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={prefs.cursorBlink} onChange={(e) => set("cursorBlink", e.target.checked)} />
              Blink
            </label>
          </div>
        )}
      </Field>
      <Field label="Scrollback lines">
        {(id) => (
          <input
            id={id}
            type="number"
            min={MIN_SCROLLBACK}
            max={MAX_SCROLLBACK}
            step={1000}
            className={FIELD}
            value={prefs.scrollback}
            onChange={(e) => set("scrollback", Math.min(MAX_SCROLLBACK, Math.max(MIN_SCROLLBACK, Math.round(Number(e.target.value) || MIN_SCROLLBACK))))}
          />
        )}
      </Field>
      <Field label="New terminals start in">
        {(id) => (
          <select id={id} className={FIELD} value={prefs.startIn} onChange={(e) => set("startIn", e.target.value as TerminalPrefs["startIn"])}>
            <option value="root">/ (the top of the server)</option>
            <option value="home">My home folder</option>
          </select>
        )}
      </Field>
      <p className="text-xs text-muted-foreground sm:col-span-2 lg:col-span-3">
        These are kept in this browser only. The shell, its theme, aliases and default editor are the server's:{" "}
        <Link to="/settings" search={{ tab: "terminal" }} className="text-signal-strong hover:underline">
          change your shell, theme or editor
        </Link>
        .
      </p>
    </div>
  );
}

function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      {children(id)}
    </div>
  );
}
