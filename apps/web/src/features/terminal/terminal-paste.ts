/** One kind of command worth reading twice before it runs. */
interface RiskRule {
  pattern: RegExp;
  warning: string;
}

/**
 * Commands that do lasting damage when pasted from a web page without
 * reading them. Matching is deliberately loose: a false alarm costs a
 * click, a missed one can cost the server.
 */
const RISK_RULES: readonly RiskRule[] = [
  {
    pattern: /\brm\s+(?:-[a-z]*(?:rf|fr)[a-z]*|-[a-z]*r[a-z]*\s+-[a-z]*f[a-z]*|-[a-z]*f[a-z]*\s+-[a-z]*r[a-z]*|--recursive\b[^\n]*--force\b|--force\b[^\n]*--recursive\b)/i,
    warning: "rm -rf deletes a folder and everything in it, with no undo and no bin to restore from.",
  },
  {
    pattern: /\bchmod\s+(?:-[a-z]*\s+)*0?777\b/i,
    warning: "chmod 777 lets every account on the server change those files; with -R, everything below too.",
  },
  {
    pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+(?:-\S+\s+)*)?(?:ba|z|da|k)?sh\b/i,
    warning: "This downloads a script and runs it straight away. Download it first, read it, then run it.",
  },
  {
    pattern: /(?:^|[\s;&|(`])(?:sudo|su|doas)(?=\s|$)/m,
    warning: "sudo or su runs what follows as root, with full control of the server.",
  },
  {
    pattern: /\bmkfs(?:\.\w+)?\b/i,
    warning: "mkfs formats a disk or partition: everything on it is erased.",
  },
  {
    pattern: /\bdd\b[^\n]*\bof=\/dev\//i,
    warning: "dd writing to a device (of=/dev/…) overwrites a disk directly.",
  },
  {
    pattern: />\s*\/dev\/(?:sd|hd|vd|xvd|nvme|mmcblk)/i,
    warning: "Writing into /dev/sd…, /dev/nvme… overwrites a disk directly.",
  },
  {
    pattern: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    warning: "This is a fork bomb: it starts processes until the server stops responding.",
  },
];

/** What a paste would do, so the terminal can ask first. */
export interface PasteReview {
  /** Show the confirmation instead of pasting straight away. */
  needsConfirm: boolean;
  /** Lines in the text (a trailing newline counts as pressing Enter). */
  lines: number;
  /** It would press Enter, so the shell may run it as soon as it arrives. */
  runsCommands: boolean;
  /** Plain-English warnings, one per risky kind of command. */
  risks: string[];
}

/**
 * Pasting more than one line asks first, the way modern terminals do:
 * each newline is an Enter, so pasted commands could run by surprise.
 * Risky commands ask even on one line, and a root shell says so.
 */
export function reviewPaste(text: string, isRoot = false): PasteReview {
  const normalized = text.replace(/\r\n?/g, "\n");
  const runsCommands = normalized.includes("\n");
  const lines = normalized.replace(/\n$/, "").split("\n").length;
  const risks = RISK_RULES.filter((rule) => rule.pattern.test(normalized)).map((rule) => rule.warning);
  if (isRoot && (runsCommands || risks.length > 0)) {
    risks.push("This is a root shell: whatever runs here has full control of the server.");
  }
  return { needsConfirm: runsCommands || risks.length > 0, lines, runsCommands, risks };
}
