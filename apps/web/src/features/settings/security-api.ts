import { z } from "zod";
import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import {
  allowlistSchema,
  auditPageSchema,
  passwordResultSchema,
  rootLoginChangeSchema,
  rootLoginSchema,
  sessionItemSchema,
  totpConfirmSchema,
  totpDisabledSchema,
  totpStartSchema,
  totpStatusSchema,
  type Allowlist,
  type AuditFilter,
  type AuditPage,
  type PasswordResult,
  type RootLogin,
  type RootLoginChange,
  type SessionItem,
  type TotpStart,
  type TotpStatus,
} from "./security-contracts";
import { AUDIT_PAGE_SIZE } from "./security-format";

export function changePassword(currentPassword: string, newPassword: string): Promise<PasswordResult> {
  return requestData(api.post<unknown>("/account/password", { currentPassword, newPassword }), passwordResultSchema);
}

export function setPassword(user: string, newPassword: string): Promise<PasswordResult> {
  return requestData(api.post<unknown>("/account/password/reset", { user, newPassword }), passwordResultSchema);
}

export function getTotpStatus(signal?: AbortSignal): Promise<TotpStatus> {
  return requestData(api.get<unknown>("/account/totp", { signal }), totpStatusSchema);
}

export function startTotp(): Promise<TotpStart> {
  return requestData(api.post<unknown>("/account/totp/enroll", {}), totpStartSchema);
}

export async function confirmTotp(code: string): Promise<string[]> {
  return (await requestData(api.post<unknown>("/account/totp/confirm", { code }), totpConfirmSchema)).recoveryCodes;
}

export async function disableTotp(password: string, code: string): Promise<boolean> {
  return (await requestData(api.post<unknown>("/account/totp/disable", { password, code }), totpDisabledSchema)).disabled;
}

export async function resetTotp(user: string): Promise<boolean> {
  return (await requestData(api.post<unknown>("/account/totp/reset", { user }), totpDisabledSchema)).disabled;
}

export function getSessions(everyone: boolean, signal?: AbortSignal): Promise<SessionItem[]> {
  return requestData(api.get<unknown>("/account/sessions", { params: everyone ? { all: "true" } : {}, signal }), z.array(sessionItemSchema));
}

export function revokeSession(id: string): Promise<null> {
  return requestData(api.delete<unknown>(`/account/sessions/${encodeURIComponent(id)}`), z.null());
}

export async function revokeOtherSessions(): Promise<number> {
  return (await requestData(api.post<unknown>("/account/sessions/revoke-others", {}), z.object({ loggedOut: z.number() }))).loggedOut;
}

export function getAllowlist(signal?: AbortSignal): Promise<Allowlist> {
  return requestData(api.get<unknown>("/access/allowlist", { signal }), allowlistSchema);
}

export function saveAllowlist(entries: string[]): Promise<Allowlist> {
  return requestData(api.put<unknown>("/access/allowlist", { entries }), allowlistSchema);
}

export function getRootLogin(signal?: AbortSignal): Promise<RootLogin> {
  return requestData(api.get<unknown>("/access/root-login", { signal }), rootLoginSchema);
}

export function saveRootLogin(allow: boolean): Promise<RootLoginChange> {
  return requestData(api.put<unknown>("/access/root-login", { allow }), rootLoginChangeSchema);
}

export function getAuditPage(filter: AuditFilter, signal?: AbortSignal): Promise<AuditPage> {
  const params: Record<string, string | number> = { limit: AUDIT_PAGE_SIZE, offset: filter.offset };
  if (filter.action.trim()) params.action = filter.action.trim();
  if (filter.user.trim()) params.user = filter.user.trim();
  if (filter.result) params.ok = filter.result === "ok" ? "true" : "false";
  return requestData(api.get<unknown>("/access/audit", { params, signal }), auditPageSchema);
}
