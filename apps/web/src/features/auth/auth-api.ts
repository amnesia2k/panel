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

export function logout(): Promise<null> {
  return requestData(api.post<unknown>("/auth/logout", {}), z.null());
}
