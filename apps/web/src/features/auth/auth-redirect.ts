/**
 * Where to go after logging in. Only same-app paths are accepted, so a
 * crafted link (?next=https://evil.example or //evil.example) can't send a
 * freshly logged-in user to another site.
 */
export function safeNextPath(next: unknown): string {
  if (typeof next !== "string") return "/";
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return "/";
  if (next.startsWith("/login")) return "/";
  return next;
}
