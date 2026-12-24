/** What a guide can fill into its commands. */
export interface GuideContext {
  /** This server's address, as the browser reached it. */
  host: string;
  /** The logged-in panel user. */
  me: string;
  /** The form's current values. */
  values: Record<string, unknown>;
}

/** A form value as text, or the fallback when it is empty. */
export function valueOr(values: Record<string, unknown>, name: string, fallback: string): string {
  const value = values[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
}

/** The address the panel was opened on, for ssh commands. */
export function serverHost(): string {
  return typeof window === "undefined" ? "your-server" : window.location.hostname;
}
