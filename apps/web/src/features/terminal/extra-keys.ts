/**
 * The phone's extra key row: keys a phone keyboard lacks (Esc, Tab, Ctrl,
 * Alt, arrows) and symbols that hide on its second page. Ctrl and Alt are
 * sticky: tap one, then the next key (from the row or the phone's keyboard)
 * gets it.
 */
export const EXTRA_KEYS = ["esc", "tab", "ctrl", "alt", "left", "up", "down", "right", "|", "~", "/", "-"] as const;
export type ExtraKey = (typeof EXTRA_KEYS)[number];

export const EXTRA_KEY_LABEL: Record<ExtraKey, string> = {
  esc: "Esc",
  tab: "Tab",
  ctrl: "Ctrl",
  alt: "Alt",
  left: "←",
  up: "↑",
  down: "↓",
  right: "→",
  "|": "|",
  "~": "~",
  "/": "/",
  "-": "-",
};

export interface Modifiers {
  ctrl: boolean;
  alt: boolean;
}

export const NO_MODIFIERS: Modifiers = Object.freeze({ ctrl: false, alt: false });

const ESC = "\x1b";

/** Final letter of each arrow's escape sequence. */
const ARROW_FINAL = { up: "A", down: "B", right: "C", left: "D" } as const;
type Arrow = keyof typeof ARROW_FINAL;

function isArrow(key: ExtraKey): key is Arrow {
  return key in ARROW_FINAL;
}

/**
 * xterm's modifier parameter: 1 + (Shift 1) + (Alt 2) + (Ctrl 4), as in
 * ESC [ 1 ; 5 A for Ctrl+Up.
 */
function modifierParameter(mods: Modifiers): number {
  return 1 + (mods.alt ? 2 : 0) + (mods.ctrl ? 4 : 0);
}

/** Ctrl applied to one typed character, as a real keyboard sends it. */
function controlCharacter(char: string): string {
  if (/^[a-z]$/i.test(char)) return String.fromCharCode(char.toUpperCase().charCodeAt(0) & 0x1f);
  switch (char) {
    case " ":
    case "@":
    case "2":
      return "\x00";
    case "[":
    case "3":
      return ESC;
    case "\\":
    case "4":
      return "\x1c";
    case "]":
    case "5":
      return "\x1d";
    case "^":
    case "6":
      return "\x1e";
    case "_":
    case "-":
    case "7":
      return "\x1f";
    case "?":
    case "8":
      return "\x7f";
    default:
      return char;
  }
}

/**
 * Applies sticky Ctrl/Alt to what the phone's keyboard typed. Only a single
 * character takes Ctrl (Ctrl+C, Ctrl+D); Alt prefixes ESC, as terminals do
 * for Meta.
 */
export function applyModifiers(data: string, mods: Modifiers): string {
  if (!mods.ctrl && !mods.alt) return data;
  let out = mods.ctrl && [...data].length === 1 ? controlCharacter(data) : data;
  if (mods.alt) out = ESC + out;
  return out;
}

/**
 * The bytes one extra key sends. Arrows follow the terminal's cursor key
 * mode: vim, less and nano switch to application mode (ESC O A), the shell
 * prompt uses normal mode (ESC [ A). Ctrl and Alt return "" (they only
 * arm the next key).
 */
export function extraKeySequence(key: ExtraKey, mods: Modifiers, applicationCursor: boolean): string {
  if (key === "ctrl" || key === "alt") return "";
  if (isArrow(key)) {
    const final = ARROW_FINAL[key];
    if (mods.ctrl || mods.alt) return `${ESC}[1;${modifierParameter(mods)}${final}`;
    return applicationCursor ? `${ESC}O${final}` : `${ESC}[${final}`;
  }
  if (key === "esc") return mods.alt ? ESC + ESC : ESC;
  if (key === "tab") return mods.alt ? ESC + "\t" : "\t";
  return applyModifiers(key, mods);
}
