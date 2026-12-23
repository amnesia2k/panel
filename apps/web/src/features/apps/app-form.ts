import type { FormValues } from "@/features/setup/recipe-form";
import type { Job } from "@/features/setup/setup-contracts";
import type { AppSettings, Inspection } from "./apps-contracts";

/** The app recipes, built into the helper. */
export const APP_RECIPE = "app";
export const APP_REMOVE_RECIPE = "app-remove";

/** The recipe's choice for "the account's default Node.js". */
const DEFAULT_NODE = "default";

/** What makes a new app: chosen before the deploy form. */
export interface NewAppSource {
  name: string;
  user: string;
  repo: string;
  branch: string;
}

/** A deployed app's settings as the app recipe's inputs, to deploy it again. */
export function appInputs(s: AppSettings): Record<string, unknown> {
  return {
    name: s.name,
    user: s.user,
    repo: s.repo,
    branch: s.branch,
    // Empty keeps the stored token: it is never sent back to the browser.
    token: "",
    runtime: s.runtime,
    node_version: s.nodeVersion || DEFAULT_NODE,
    install_command: s.install ?? "",
    build_command: s.build ?? "",
    migrate_command: s.migrate ?? "",
    start_command: s.start ?? "",
    port: s.port,
    load_env: s.loadEnv,
  };
}

/** The deploy form for a new app, filled in from what the repository holds. */
export function newAppInputs(source: NewAppSource, found: Inspection, token: string): Record<string, unknown> {
  return {
    ...source,
    token,
    runtime: found.runtime,
    node_version: found.nodeVersion || DEFAULT_NODE,
    install_command: found.install ?? "",
    build_command: found.build ?? "",
    migrate_command: found.migrate ?? "",
    start_command: found.start ?? "",
    port: found.port ?? 3000,
    load_env: true,
  };
}

/** Fields that only matter for one runtime, or for HTTPS, stay out of the way. */
export function isAppFieldHidden(name: string, values: FormValues): boolean {
  const compose = values.runtime === "compose";
  switch (name) {
    case "token":
      return typeof values.repo !== "string" || !values.repo.startsWith("https://");
    case "node_version":
    case "install_command":
    case "build_command":
    case "migrate_command":
    case "start_command":
    case "load_env":
      return compose;
    default:
      return false;
  }
}

/** The app's deploys (and removal), newest first, from the change history. */
export function deploysOf(jobs: readonly Job[], name: string): Job[] {
  return jobs.filter((job) => (job.recipeId === APP_RECIPE || job.recipeId === APP_REMOVE_RECIPE) && job.inputs.name === name);
}

/** Where GitHub or GitLab sends a push for this app. */
export function webhookUrl(origin: string, base: string, name: string): string {
  return `${origin}${base}/api/v1/hooks/apps/${encodeURIComponent(name)}`;
}

/** An SSH repository (deploy key) rather than HTTPS (public or a token). */
export function isSshRepo(repo: string): boolean {
  return !repo.startsWith("https://");
}

/** A commit as people read it: the first 7 characters. */
export function shortCommit(commit: string): string {
  return commit.slice(0, 7);
}

/** Bytes as MB, for a process's memory. */
export function formatMemory(bytes: number | undefined): string {
  if (bytes === undefined) return "";
  return `${Math.round(bytes / 1_048_576)} MB`;
}
