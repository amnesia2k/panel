import { api } from "@/lib/api/clients";
import { requestData } from "@/lib/api/request";
import {
  appControlSchema,
  appEnvSchema,
  appHookSchema,
  appLogsSchema,
  appsListSchema,
  deployKeySchema,
  gitAccessSchema,
  hostKeySchema,
  inspectSchema,
  otherAppsSchema,
  portsListSchema,
  type AppAction,
  type AppEntry,
  type AppEnv,
  type AppHook,
  type AppSource,
  type AppStatus,
  type DeployKey,
  type GitAccess,
  type HookAction,
  type HostKey,
  type Inspection,
  type OtherApp,
  type ListeningPort,
  appAccountsSchema,
  type AppAccount,
} from "./apps-contracts";

const appPath = (name: string) => `/apps/${encodeURIComponent(name)}`;

export async function listApps(signal?: AbortSignal): Promise<AppEntry[]> {
  return (await requestData(api.get<unknown>("/apps", { signal }), appsListSchema)).apps;
}

/** The people's accounts an app can run as, admins marked. */
export async function listAccounts(signal?: AbortSignal): Promise<AppAccount[]> {
  return (await requestData(api.get<unknown>("/apps/accounts", { signal }), appAccountsSchema)).accounts;
}

/** Read-only: apps started outside the panel and every folder in /var/www and /srv. */
export async function listOtherApps(signal?: AbortSignal): Promise<OtherApp[]> {
  return (await requestData(api.get<unknown>("/apps/others", { signal }), otherAppsSchema)).apps;
}

export async function listPorts(signal?: AbortSignal): Promise<ListeningPort[]> {
  return (await requestData(api.get<unknown>("/ports", { signal }), portsListSchema)).ports;
}

/** Read-only: the host's key, unless the panel already knows it. */
export function getHostKey(repo: string, user: string): Promise<HostKey> {
  return requestData(api.post<unknown>("/git/host-key", { repo, user }), hostKeySchema);
}

/** Makes the app's deploy key (keeps one that exists) and trusts the confirmed host keys. */
export function makeDeployKey(source: AppSource, trust: string[]): Promise<DeployKey> {
  const body = { app: source.app, user: source.user, repo: source.repo, ...(trust.length > 0 ? { trust } : {}) };
  return requestData(api.post<unknown>("/git/key", body), deployKeySchema);
}

/** Read-only: can the app's account read the repository, and which branches does it have? */
export function checkAccess(source: AppSource): Promise<GitAccess> {
  return requestData(api.post<unknown>("/git/access", source, { timeout: 60_000 }), gitAccessSchema);
}

/** Read-only: a shallow look at the branch to fill the deploy form. */
export function inspectRepo(source: AppSource, branch: string): Promise<Inspection> {
  return requestData(api.post<unknown>("/apps/inspect", { ...source, branch }, { timeout: 120_000 }), inspectSchema);
}

export async function getLogs(name: string, lines: number, signal?: AbortSignal): Promise<string> {
  return (await requestData(api.get<unknown>(`${appPath(name)}/logs`, { params: { lines }, signal }), appLogsSchema)).text;
}

export async function controlApp(name: string, action: AppAction): Promise<AppStatus> {
  return (await requestData(api.post<unknown>(`${appPath(name)}/control`, { action }, { timeout: 60_000 }), appControlSchema)).status;
}

/** 1006 until the password was confirmed in the last 5 minutes. */
export function getEnv(name: string): Promise<AppEnv> {
  return requestData(api.get<unknown>(`${appPath(name)}/env`), appEnvSchema);
}

export async function saveEnv(name: string, envFile: string): Promise<void> {
  await api.put(`${appPath(name)}/env`, { envFile });
}

/** show and create return the secret: both need a fresh password. */
export function changeHook(name: string, action: HookAction): Promise<AppHook> {
  return requestData(api.post<unknown>(`${appPath(name)}/hook`, { action }), appHookSchema);
}
