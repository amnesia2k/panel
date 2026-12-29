/**
 * Paths the way a shell reads them, so the address bar takes what people
 * type after `cd`: absolute paths, ~ and ~user, .., and paths relative to
 * the open folder. The helper checks every path again; this only works out
 * which one was meant.
 */

/** Homes by account name, for ~user (from /etc/passwd via the helper). */
export type Homes = ReadonlyMap<string, string>;

/** An account name as useradd allows it, for ~user. */
const ACCOUNT_NAME = /^[a-z_][a-z0-9_.-]*\$?$/;

/** Resolves "." and ".." and doubled slashes in an absolute path. */
export function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return `/${parts.join("/")}`;
}

/** The folder a path is in; "/" for "/" itself (as `cd ..` at the top). */
export function parentOf(path: string): string {
  return normalizePath(`${path}/..`);
}

/** The last part of a path; "/" for the root. */
export function baseName(path: string): string {
  if (path === "/") return "/";
  return path.slice(path.lastIndexOf("/") + 1);
}

/** A name inside a folder. */
export function joinPath(dir: string, name: string): string {
  return normalizePath(`${dir}/${name}`);
}

export type Resolved = { ok: true; path: string } | { ok: false; error: string };

/**
 * What `cd <input>` would open from cwd. ~ is the account's own home, ~bob
 * bob's; an unknown ~user is an error (bash would leave it as a name).
 */
export function resolvePath(input: string, cwd: string, home: string, homes: Homes): Resolved {
  const typed = input.trim();
  if (typed === "") return { ok: true, path: cwd };
  if (typed.includes("\0")) return { ok: false, error: "A path can't contain a NUL character." };
  if (typed === "~" || typed.startsWith("~/")) {
    return { ok: true, path: normalizePath(home + typed.slice(1)) };
  }
  if (typed.startsWith("~")) {
    const slash = typed.indexOf("/");
    const name = typed.slice(1, slash < 0 ? undefined : slash);
    const rest = slash < 0 ? "" : typed.slice(slash);
    const userHome = ACCOUNT_NAME.test(name) ? homes.get(name) : undefined;
    if (!userHome) return { ok: false, error: `There is no account called ${name} on this server.` };
    return { ok: true, path: normalizePath(userHome + rest) };
  }
  if (typed.startsWith("/")) return { ok: true, path: normalizePath(typed) };
  return { ok: true, path: normalizePath(`${cwd}/${typed}`) };
}

/** One step of the breadcrumbs: "/", then each folder down to path. */
export interface Crumb {
  name: string;
  path: string;
}

export function crumbs(path: string): Crumb[] {
  const out: Crumb[] = [{ name: "/", path: "/" }];
  let at = "";
  for (const part of normalizePath(path).split("/").filter(Boolean)) {
    at += `/${part}`;
    out.push({ name: part, path: at });
  }
  return out;
}

/** The path as the shell prompt shows it: ~ for the account's own home. */
export function tildePath(path: string, home: string): string {
  if (home === "/" || home === "") return path;
  if (path === home) return "~";
  if (path.startsWith(`${home}/`)) return `~${path.slice(home.length)}`;
  return path;
}
