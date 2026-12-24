import { queryOptions, useQuery } from "@tanstack/react-query";
import { listFolder, readFile } from "./files-api";
import { filesKeys } from "./files-keys";

export const folderQueryOptions = (dir: string, path: string) =>
  queryOptions({
    queryKey: filesKeys.folder(dir, path),
    queryFn: ({ signal }) => listFolder(dir, path, signal),
    enabled: dir !== "",
  });

export function useFolder(dir: string, path: string) {
  return useQuery(folderQueryOptions(dir, path));
}

/**
 * A file's content. Not retried (a 1006 asks for the password instead), and
 * dropped from the cache as soon as it is closed, since it may be a secret.
 */
export function useFileContent(dir: string, path: string) {
  return useQuery({
    queryKey: filesKeys.content(dir, path),
    queryFn: ({ signal }) => readFile(dir, path, signal),
    enabled: dir !== "" && path !== "",
    retry: false,
    gcTime: 0,
  });
}
