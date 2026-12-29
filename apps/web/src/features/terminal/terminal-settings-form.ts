import type { TerminalSettings } from "./terminal-contracts";

/** The helper's rule for account names (Debian's NAME_REGEX). */
const ACCOUNT_NAME = /^[a-z_][a-z0-9_-]{0,30}\$?$/;
/** Idle limits Settings › Access offers; the panel session ends after 30 idle minutes anyway. */
export const MIN_IDLE_MINUTES = 5;
export const MAX_IDLE_MINUTES = 30;
const MAX_ACCOUNTS = 64;

/** The accounts box: one name per line (commas and spaces work too). */
export function parseAccounts(text: string): string[] {
  return [...new Set(text.split(/[\s,]+/).filter((name) => name !== ""))];
}

/** What's wrong with the form, or undefined when it can be saved. */
export function settingsProblem(settings: TerminalSettings): string | undefined {
  const bad = settings.accounts.find((name) => !ACCOUNT_NAME.test(name));
  if (bad) return `"${bad.slice(0, 40)}" isn't an account name (lowercase letters, digits, - and _).`;
  if (settings.accounts.length > MAX_ACCOUNTS) return `At most ${MAX_ACCOUNTS} accounts; give the rest the admin group instead.`;
  if (!Number.isInteger(settings.idleMinutes) || settings.idleMinutes < MIN_IDLE_MINUTES || settings.idleMinutes > MAX_IDLE_MINUTES) {
    return `Idle close must be ${MIN_IDLE_MINUTES} to ${MAX_IDLE_MINUTES} minutes.`;
  }
  if (settings.enabled && !settings.admins && settings.accounts.length === 0) return "Allow admins or name at least one account, or nobody can use it.";
  return undefined;
}
