import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import { loginCheckSchema, sshAccessSchema, sshKeysSchema, type LoginCheck, type SshAccess, type SshKeys } from "./ssh-access-contracts";

export function getSshAccess(signal?: AbortSignal): Promise<SshAccess> {
  return requestData(api.get<unknown>("/ssh-access", { signal }), sshAccessSchema);
}

export function getSshKeys(user: string, signal?: AbortSignal): Promise<SshKeys> {
  return requestData(api.get<unknown>("/ssh-access/keys", { params: { user }, signal }), sshKeysSchema);
}

/** One look in sshd's journal for a login with this key, not a live wait. */
export function checkKeyLogin(user: string, fingerprint: string, since?: string): Promise<LoginCheck> {
  return requestData(api.get<unknown>("/ssh-access/login-check", { params: { user, fingerprint, since } }), loginCheckSchema);
}
