import type { AuditFilter } from "./security-contracts";

/** Query keys for Settings › account, sessions, access and audit. */
export const securityKeys = {
  all: ["security"] as const,
  sessions: (everyone: boolean) => [...securityKeys.all, "sessions", everyone] as const,
  totp: () => [...securityKeys.all, "totp"] as const,
  allowlist: () => [...securityKeys.all, "allowlist"] as const,
  rootLogin: () => [...securityKeys.all, "root-login"] as const,
  audit: (filter: AuditFilter) => [...securityKeys.all, "audit", filter] as const,
};
