import type { AppAccount } from "./apps-contracts";

/**
 * The account the new-app form starts on: you, if you have an account
 * here; else the first admin; else the first account. "" with none.
 */
export function defaultAccount(accounts: readonly AppAccount[] | undefined, me: string | undefined): string {
  if (!accounts || accounts.length === 0) return "";
  if (me && accounts.some((a) => a.name === me)) return me;
  return (accounts.find((a) => a.admin) ?? accounts[0])?.name ?? "";
}
