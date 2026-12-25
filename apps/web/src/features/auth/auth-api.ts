import { z } from "zod";
import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import {
  currentSessionSchema,
  loginStatusSchema,
  sessionViewSchema,
  type CurrentSession,
  type LoginStatus,
  type SessionView,
} from "./auth-contracts";

export interface LoginInput {
  username: string;
  password: string;
  claimToken?: string;
  /** The authenticator app's code or a recovery code, once two-step login is on. */
  totpCode?: string;
}

export function getLoginStatus(signal?: AbortSignal): Promise<LoginStatus> {
  return requestData(api.get<unknown>("/auth/status", { signal }), loginStatusSchema);
}

export function getCurrentSession(signal?: AbortSignal): Promise<CurrentSession> {
  return requestData(api.get<unknown>("/auth/session", { signal }), currentSessionSchema);
}

export function login(input: LoginInput): Promise<SessionView> {
  return requestData(api.post<unknown>("/auth/login", input), sessionViewSchema);
}

/** Confirms the password; destructive actions accept it for 5 minutes. */
export function reauth(password: string): Promise<{ reauthenticatedAt: string }> {
  return requestData(api.post<unknown>("/auth/reauth", { password }), z.object({ reauthenticatedAt: z.string() }));
}

export function logout(): Promise<null> {
  return requestData(api.post<unknown>("/auth/logout", {}), z.null());
}
