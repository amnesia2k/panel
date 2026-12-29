import { keepPreviousData, queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { getAllowlist, getAuditPage, getRootLogin, getSessions, getTotpStatus } from "./security-api";
import type { AuditFilter } from "./security-contracts";
import { securityKeys } from "./security-keys";

export const totpStatusQueryOptions = () =>
  queryOptions({ queryKey: securityKeys.totp(), queryFn: ({ signal }) => getTotpStatus(signal) });

export function useTotpStatus() {
  return useQuery(totpStatusQueryOptions());
}

export const sessionsQueryOptions = (everyone: boolean) =>
  queryOptions({ queryKey: securityKeys.sessions(everyone), queryFn: ({ signal }) => getSessions(everyone, signal) });

export function useSessions(everyone: boolean) {
  return useQuery(sessionsQueryOptions(everyone));
}

export function useAllowlist(enabled: boolean) {
  return useQuery({ queryKey: securityKeys.allowlist(), queryFn: ({ signal }) => getAllowlist(signal), enabled });
}

/** Whether root may log in to the panel (admins only: Settings › Access, the setup suggestion). */
export function useRootLogin(enabled: boolean) {
  return useQuery({ queryKey: securityKeys.rootLogin(), queryFn: ({ signal }) => getRootLogin(signal), enabled });
}

export function useAuditPage(filter: AuditFilter, enabled: boolean) {
  return useQuery({
    queryKey: securityKeys.audit(filter),
    queryFn: ({ signal }) => getAuditPage(filter, signal),
    enabled,
    // Keep the old page on screen while the next one loads.
    placeholderData: keepPreviousData,
  });
}

/** Refetches everything on these panels after a change. */
export function useRefreshSecurity() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: securityKeys.all });
}
