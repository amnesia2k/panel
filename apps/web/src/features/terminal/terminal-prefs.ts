import { z } from "zod";

/** The terminal's look and feel, remembered per browser (PLAN.md 5.12.2). */
export const TERMINAL_FONTS = ["meslo", "jetbrains", "system"] as const;
export type TerminalFont = (typeof TERMINAL_FONTS)[number];

export const TERMINAL_FONT_LABEL: Record<TerminalFont, string> = {
  meslo: "MesloLGS NF (draws prompt icons)",
  jetbrains: "JetBrains Mono",
  system: "Your computer's monospace font",
};

/** CSS font-family per choice. The Nerd Font comes first so p10k icons draw. */
export const TERMINAL_FONT_FAMILY: Record<TerminalFont, string> = {
  meslo: '"MesloLGS NF", ui-monospace, monospace',
  jetbrains: '"JetBrains Mono Variable", ui-monospace, monospace',
  system: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
};

export const TERMINAL_THEMES = ["panel", "dracula", "one-dark", "solarized-dark", "solarized-light", "github-light"] as const;
export type TerminalThemeName = (typeof TERMINAL_THEMES)[number];

export const CURSOR_STYLES = ["block", "bar", "underline"] as const;
export type CursorStyle = (typeof CURSOR_STYLES)[number];

/** Where a new terminal starts when no folder was asked for. */
export const START_IN = ["root", "home"] as const;
export type StartIn = (typeof START_IN)[number];

/** Font size limits, for the picker and for pinch to zoom. */
export const MIN_FONT_SIZE = 8;
export const MAX_FONT_SIZE = 32;
export const MIN_SCROLLBACK = 1_000;
export const MAX_SCROLLBACK = 100_000;

const prefsSchema = z.object({
  font: z.enum(TERMINAL_FONTS).catch("meslo"),
  fontSize: z.number().int().min(MIN_FONT_SIZE).max(MAX_FONT_SIZE).catch(14),
  theme: z.enum(TERMINAL_THEMES).catch("panel"),
  cursorStyle: z.enum(CURSOR_STYLES).catch("block"),
  cursorBlink: z.boolean().catch(true),
  scrollback: z.number().int().min(MIN_SCROLLBACK).max(MAX_SCROLLBACK).catch(10_000),
  startIn: z.enum(START_IN).catch("root"),
  /** The note about Ctrl+W/T/N was dismissed. */
  keysNoteDismissed: z.boolean().catch(false),
});
export type TerminalPrefs = z.infer<typeof prefsSchema>;

const STORAGE_KEY = "panel.terminal.prefs";

/** Parses saved preferences; anything missing or broken falls back to its default. */
export function parsePrefs(raw: unknown): TerminalPrefs {
  const value = typeof raw === "object" && raw !== null ? raw : {};
  return prefsSchema.parse(value);
}

export const DEFAULT_PREFS: TerminalPrefs = Object.freeze(parsePrefs({}));

/** This browser's preferences. Storage can be blocked, so reads never throw. */
export function readPrefs(storage: Pick<Storage, "getItem"> = localStorage): TerminalPrefs {
  try {
    const saved = storage.getItem(STORAGE_KEY);
    return parsePrefs(saved ? (JSON.parse(saved) as unknown) : {});
  } catch {
    return DEFAULT_PREFS;
  }
}

export function writePrefs(prefs: TerminalPrefs, storage: Pick<Storage, "setItem"> = localStorage): void {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Private windows may block storage; the choice still applies for this visit.
  }
}

/** Keeps a font size inside the limits, rounded to whole pixels. */
export function clampFontSize(size: number): number {
  if (!Number.isFinite(size)) return DEFAULT_PREFS.fontSize;
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(size)));
}

/** Pinch to zoom: the size grows with the distance between the two fingers. */
export function pinchFontSize(startSize: number, startDistance: number, distance: number): number {
  if (startDistance <= 0) return clampFontSize(startSize);
  return clampFontSize(startSize * (distance / startDistance));
}
