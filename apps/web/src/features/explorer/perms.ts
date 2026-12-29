/**
 * Permission bits as `ls -l` writes them and as chmod takes them, so the
 * chmod dialog's checkboxes and its octal box always say the same thing.
 */

/** Who a group of three bits is for, in ls order. */
export const WHO = ["owner", "group", "others"] as const;
export type Who = (typeof WHO)[number];
export const WHAT = ["read", "write", "execute"] as const;
export type What = (typeof WHAT)[number];

/** setuid, setgid and sticky: the fourth octal digit. */
const SETUID = 0o4000;
const SETGID = 0o2000;
const STICKY = 0o1000;
/** Every bit chmod sets. */
export const MAX_PERM = 0o7777;
/** Write for others: anyone on the server may change it. */
const OTHERS_WRITE = 0o002;

/** The bit for one checkbox: owner read is 0o400, others execute 0o001. */
export function bitFor(who: Who, what: What): number {
  return 1 << ((2 - WHO.indexOf(who)) * 3 + (2 - WHAT.indexOf(what)));
}

/** rwxr-x--- with s, S, t and T where ls shows them. */
export function formatPerm(perm: number): string {
  const letters = ["r", "w", "x"];
  const chars: string[] = [];
  for (const who of WHO) {
    for (const [i, what] of WHAT.entries()) {
      chars.push(perm & bitFor(who, what) ? (letters[i] ?? "-") : "-");
    }
  }
  const special: [number, number, string][] = [
    [SETUID, 2, "s"],
    [SETGID, 5, "s"],
    [STICKY, 8, "t"],
  ];
  for (const [bit, pos, letter] of special) {
    if (perm & bit) chars[pos] = chars[pos] === "x" ? letter : letter.toUpperCase();
  }
  return chars.join("");
}

/** The kind letter ls puts first: d, l, - or ?. */
export function kindLetter(kind: string, type = ""): string {
  if (kind === "dir") return "d";
  if (kind === "link") return "l";
  if (kind === "file") return "-";
  const byType: Record<string, string> = { fifo: "p", socket: "s", "block device": "b", "character device": "c" };
  return byType[type] ?? "?";
}

/** 750 or 0750 → 0o750; anything else → undefined. */
export function parseOctal(text: string): number | undefined {
  const t = text.trim();
  if (!/^[0-7]{3,4}$/.test(t)) return undefined;
  return Number.parseInt(t, 8);
}

/** 0o750 → "750", 0o4755 → "4755" (the digits chmod takes). */
export function toOctal(perm: number): string {
  const digits = (perm & MAX_PERM).toString(8);
  return perm & 0o7000 ? digits.padStart(4, "0") : digits.padStart(3, "0");
}

/** Anyone on the server may change it (777, 666, o+w). */
export function isWorldWritable(perm: number): boolean {
  return (perm & OTHERS_WRITE) !== 0;
}

/** Flips one checkbox's bit. */
export function toggleBit(perm: number, who: Who, what: What): number {
  return perm ^ bitFor(who, what);
}
