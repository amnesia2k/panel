import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { filesKeys } from "@/features/files/files-keys";
import { createEntry, deleteEntry, gitStatus, renameEntry, saveFile } from "./editor-api";

export const gitKey = (dir: string) => [...filesKeys.all, "git", dir] as const;

/** What git says about the folder; refreshed after every change made here. */
export function useGitStatus(dir: string) {
  return useQuery({
    queryKey: gitKey(dir),
    queryFn: ({ signal }) => gitStatus(dir, signal),
    enabled: dir !== "",
    retry: false,
  });
}

/** After a change: the folder listings and git's view are out of date. */
function useRefreshFolder(dir: string) {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: [...filesKeys.all, "folder", dir] });
    void queryClient.invalidateQueries({ queryKey: gitKey(dir) });
  };
}

export function useSaveFile(dir: string) {
  const refresh = useRefreshFolder(dir);
  return useMutation({ mutationFn: saveFile, onSuccess: refresh });
}

export function useCreateEntry(dir: string) {
  const refresh = useRefreshFolder(dir);
  return useMutation({ mutationFn: createEntry, onSuccess: refresh });
}

export function useRenameEntry(dir: string) {
  const refresh = useRefreshFolder(dir);
  return useMutation({ mutationFn: renameEntry, onSuccess: refresh });
}

export function useDeleteEntry(dir: string) {
  const refresh = useRefreshFolder(dir);
  return useMutation({ mutationFn: deleteEntry, onSuccess: refresh });
}
