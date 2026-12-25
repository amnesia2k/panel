import type { FileChange, GitStatus } from "./editor-contracts";

/** One letter per change, as VS Code's explorer shows them. */
export const CHANGE_LETTER: Record<FileChange["status"], string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  untracked: "U",
  conflicted: "!",
};

/** Changes by path, and the folders that hold any, for marking the tree. */
export function changeIndex(status: GitStatus | undefined) {
  const files = new Map<string, FileChange["status"]>();
  const folders = new Set<string>();
  for (const change of status?.changes ?? []) {
    files.set(change.path, change.status);
    const parts = change.path.split("/");
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join("/"));
  }
  return { files, folders };
}

/**
 * Changes a deploy refuses to pull over: tracked files only, as the app
 * recipe checks with `git status --untracked-files=no`.
 */
export function blockingChanges(status: GitStatus | undefined): number {
  return (status?.changes ?? []).filter((c) => c.status !== "untracked").length;
}

/** "src/a.ts" → "src", "a.ts" → "". */
export function parentOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** A file or folder name the editor will create: one name, nothing special. */
export function nameProblem(name: string): string | undefined {
  if (name.trim() === "") return "Type a name.";
  if (name.includes("/")) return "One name only, without slashes. Create the folder first, then the file inside it.";
  if (name === "." || name === "..") return "That name is taken by the system.";
  if (name === ".git") return "The panel doesn't change .git.";
  if (new TextEncoder().encode(name).length > 255) return "That name is too long.";
  return undefined;
}
