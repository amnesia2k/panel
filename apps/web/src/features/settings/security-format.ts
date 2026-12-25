/** Rows per audit page. */
export const AUDIT_PAGE_SIZE = 50;
/** The helper's (and the admin-user recipe's) password limits. */
export const NEW_PASSWORD_MIN = 10;
export const NEW_PASSWORD_MAX = 128;

/** One IP or range per line (commas and spaces work too); blanks and # comments dropped. */
export function parseAllowlist(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/#.*/, ""))
    .flatMap((line) => line.split(/[\s,]+/))
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

/** A short name for a browser from its User-Agent, for the sessions list. */
export function describeAgent(agent: string): string {
  if (!agent) return "Unknown browser";
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /Firefox\//.test(agent)
      ? "Firefox"
      : /Chrome\//.test(agent)
        ? "Chrome"
        : /Safari\//.test(agent)
          ? "Safari"
          : /curl\//.test(agent)
            ? "curl"
            : "A browser";
  const os = /Android/.test(agent)
    ? "Android"
    : /iPhone|iPad/.test(agent)
      ? "iOS"
      : /Windows/.test(agent)
        ? "Windows"
        : /Mac OS X/.test(agent)
          ? "macOS"
          : /Linux/.test(agent)
            ? "Linux"
            : "";
  return os ? `${browser} on ${os}` : browser;
}

/** A problem with a new password, or undefined when it's fine. */
export function newPasswordProblem(password: string, confirm: string): string | undefined {
  const length = [...password].length;
  if (length < NEW_PASSWORD_MIN) return `Use at least ${NEW_PASSWORD_MIN} characters.`;
  if (length > NEW_PASSWORD_MAX) return `Use at most ${NEW_PASSWORD_MAX} characters.`;
  // Control characters (a pasted line break) would break chpasswd's input.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(password)) return "Remove the line break or other control character.";
  if (password !== confirm) return "The two new passwords don't match.";
  return undefined;
}

/** The SVG path of a QR code's dark modules, one unit per module. */
export function qrPath(modules: readonly (readonly boolean[])[]): string {
  let path = "";
  modules.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) path += `M${x} ${y}h1v1h-1z`;
    });
  });
  return path;
}

/** "Formatted" date and time, as the rest of Settings shows them. */
export function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}
