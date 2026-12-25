/**
 * The prompt choices of the terminal-profile recipe, drawn as they will look.
 * Mirrors bashPrompts in the helper (internal/recipes/terminal_profile.go):
 * change both together.
 */
export const PROMPT_STYLES = ["keep", "simple", "informative", "minimal"] as const;
export type PromptStyle = (typeof PROMPT_STYLES)[number];

export type PromptTone = "user" | "path" | "branch" | "plain";

export interface PromptSegment {
  text: string;
  tone: PromptTone;
}

export interface PromptSample {
  user: string;
  host: string;
  /** The folder as the prompt shows it, ~ for the home folder. */
  dir: string;
  /** The Git branch of the folder, if it is a checkout. */
  branch?: string;
}

/** The prompt's parts for one style, or undefined for "keep" (nothing written). */
export function promptSegments(style: string, sample: PromptSample): PromptSegment[] | undefined {
  const { user, host, dir, branch } = sample;
  switch (style) {
    case "simple":
      return [{ text: `${user}@${host}:${dir}$ `, tone: "plain" }];
    case "minimal":
      return [{ text: `${dir} $ `, tone: "plain" }];
    case "informative":
      return [
        { text: `${user}@${host}`, tone: "user" },
        { text: ":", tone: "plain" },
        { text: dir, tone: "path" },
        ...(branch ? [{ text: ` (${branch})`, tone: "branch" as const }] : []),
        { text: "$ ", tone: "plain" },
      ];
    default:
      return undefined;
  }
}

/** The short host name a prompt shows (\h): up to the first dot. */
export function shortHost(hostname: string | undefined): string {
  const name = hostname?.split(".")[0]?.trim();
  return name ? name : "server";
}
