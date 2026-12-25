/**
 * Terminal colour codes in log lines (npm, PM2, Docker images, apt). They
 * are turned into styled segments rendered as React text, never as HTML,
 * and every other escape sequence (cursor moves, titles) is dropped, so a
 * log line can't inject markup or garble the page.
 */

/** The design system's tones a colour maps to; terminal colours are approximated. */
export type AnsiTone = "danger" | "amber" | "signal" | "series-1" | "series-2" | "muted";

export interface AnsiSegment {
  text: string;
  tone?: AnsiTone;
  bold?: boolean;
}

// Built from strings so the escape characters stay readable and lint-clean.
const ESC = "\u001b";
/** SGR: ESC [ params m (colours, bold, reset). */
const SGR = new RegExp(`${ESC}\\[([0-9;]*)m`, "g");
/** Every other control sequence: CSI (cursor, erase), OSC (titles, links) and lone escapes. */
const OTHER_ESCAPES = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]|${ESC}\\][^\\u0007${ESC}]*(?:\\u0007|${ESC}\\\\)|${ESC}[@-Z\\\\-_]?`, "g");
/** C0 control characters other than tab, which only garble a line. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point.
const CONTROL = /[\u0000-\u0008\u000b-\u001a\u001c-\u001f\u007f]/g;

const TONE_BY_CODE: Record<number, AnsiTone> = {
  30: "muted",
  31: "danger",
  32: "signal",
  33: "amber",
  34: "series-1",
  35: "series-2",
  36: "series-1",
  90: "muted",
  91: "danger",
  92: "signal",
  93: "amber",
  94: "series-1",
  95: "series-2",
  96: "series-1",
};

/**
 * A progress bar redraws its line with carriage returns: only what was
 * drawn last is what the terminal showed.
 */
function lastRedraw(line: string): string {
  const cr = line.lastIndexOf("\r", line.length - 2);
  return (cr >= 0 ? line.slice(cr + 1) : line).replace(/\r$/, "");
}

/** The line without any escape or control characters. */
export function stripAnsi(line: string): string {
  return lastRedraw(line).replace(SGR, "").replace(OTHER_ESCAPES, "").replace(CONTROL, "");
}

/** Whether a line carries colour codes worth parsing. */
export function hasAnsi(line: string): boolean {
  return line.includes(ESC);
}

/** The line as coloured segments, adjacent equal styles merged. */
export function parseAnsi(line: string): AnsiSegment[] {
  const text = lastRedraw(line).replace(OTHER_ESCAPES, (m) => (m.startsWith(`${ESC}[`) && m.endsWith("m") ? m : ""));
  const segments: AnsiSegment[] = [];
  let tone: AnsiTone | undefined;
  let bold = false;
  let last = 0;
  const push = (chunk: string) => {
    const clean = chunk.replace(CONTROL, "");
    if (!clean) return;
    const prev = segments.at(-1);
    if (prev && prev.tone === tone && Boolean(prev.bold) === bold) {
      prev.text += clean;
      return;
    }
    segments.push({ text: clean, ...(tone ? { tone } : {}), ...(bold ? { bold } : {}) });
  };
  for (const match of text.matchAll(SGR)) {
    push(text.slice(last, match.index));
    last = match.index + match[0].length;
    const params = match[1] ?? "";
    const codes = params === "" ? [0] : params.split(";").map(Number);
    for (const code of codes) {
      if (code === 0) {
        tone = undefined;
        bold = false;
      } else if (code === 1) bold = true;
      else if (code === 22) bold = false;
      else if (code === 2) tone = "muted";
      else if (code === 39) tone = undefined;
      else if (TONE_BY_CODE[code]) tone = TONE_BY_CODE[code];
    }
  }
  push(text.slice(last));
  return segments;
}
