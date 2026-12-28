/**
 * Tab in the address bar, as bash does it: fill in what every match
 * shares, add "/" when the one match is a folder, and list the choices
 * when there are several.
 */

export interface CompletionMatch {
  name: string;
  dir: boolean;
}

export interface Completion {
  /** The new text for the address bar. */
  value: string;
  /** Names to show under the bar (empty when Tab finished it). */
  choices: CompletionMatch[];
}

/** What's typed, split where Tab completes: "/etc/ngi" → "/etc/" and "ngi". */
export function splitTyped(typed: string): { head: string; prefix: string } {
  const i = typed.lastIndexOf("/");
  return { head: typed.slice(0, i + 1), prefix: typed.slice(i + 1) };
}

export function applyCompletion(typed: string, matches: CompletionMatch[], common: string): Completion {
  const { head, prefix } = splitTyped(typed);
  if (matches.length === 0) return { value: typed, choices: [] };
  if (matches.length === 1) {
    const only = matches[0] as CompletionMatch;
    return { value: head + only.name + (only.dir ? "/" : ""), choices: [] };
  }
  const longer = common.length > prefix.length && common.startsWith(prefix);
  return { value: longer ? head + common : typed, choices: matches };
}
