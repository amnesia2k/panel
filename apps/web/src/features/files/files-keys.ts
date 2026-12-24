/** Query keys for the file browser. */
export const filesKeys = {
  all: ["files"] as const,
  folder: (dir: string, path: string) => [...filesKeys.all, "folder", dir, path] as const,
  content: (dir: string, path: string) => [...filesKeys.all, "content", dir, path] as const,
};
