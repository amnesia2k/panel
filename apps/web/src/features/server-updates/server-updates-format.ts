import type { ServerUpdates } from "./server-updates-contracts";

/** "12 updates are waiting, 3 of them security fixes." */
export function waitingSummary(updates: ServerUpdates): string {
  const count = updates.packages.length;
  if (count === 0) return "Every installed package is up to date.";
  const waiting = count === 1 ? "1 update is waiting" : `${count} updates are waiting`;
  const security = updates.security.length;
  if (security === 0) return `${waiting}.`;
  if (security === count) return `${waiting}, ${count === 1 ? "a security fix" : "all security fixes"}.`;
  return `${waiting}, ${security} of them ${security === 1 ? "a security fix" : "security fixes"}.`;
}

/** How fresh the count is: "Package lists refreshed 3 hours ago." */
export function listsAge(updates: ServerUpdates): string {
  const seconds = updates.listsAgeSeconds;
  if (seconds === undefined) return "The package lists have never been downloaded on this server.";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return "Package lists refreshed less than an hour ago.";
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `Package lists refreshed ${hours === 1 ? "an hour" : `${hours} hours`} ago.`;
  return `Package lists refreshed ${Math.floor(hours / 24)} days ago.`;
}

/** Security fixes first, then the rest, each alphabetical. */
export function orderedPackages(updates: ServerUpdates): { name: string; security: boolean }[] {
  const security = new Set(updates.security);
  return [...updates.packages]
    .sort((a, b) => Number(security.has(b)) - Number(security.has(a)) || a.localeCompare(b))
    .map((name) => ({ name, security: security.has(name) }));
}
