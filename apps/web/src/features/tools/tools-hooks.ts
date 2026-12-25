import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { getToolConfig, getTools, saveToolConfig, type ToolConfigRef, type ToolConfigSave } from "./tools-api";

export const toolsQueryOptions = () => queryOptions({ queryKey: ["tools"] as const, queryFn: ({ signal }) => getTools(signal) });

export function useTools() {
  return useQuery(toolsQueryOptions());
}

const toolConfigKey = (ref: ToolConfigRef) => ["tools", "config", ref.tool, ref.user, ref.path ?? ""] as const;

/**
 * A config file as it is on the server now. Never served from cache: an
 * edit must start from the current file, or saving it is refused.
 */
export function useToolConfig(ref: ToolConfigRef | undefined) {
  return useQuery({
    queryKey: ref ? toolConfigKey(ref) : ["tools", "config", "none"],
    queryFn: ({ signal }) => getToolConfig(ref as ToolConfigRef, signal),
    enabled: ref !== undefined,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function useSaveToolConfig() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (file: ToolConfigSave) => saveToolConfig(file),
    onSuccess: (_, file) => {
      void queryClient.invalidateQueries({ queryKey: ["tools", "config", file.tool, file.user] });
    },
  });
}
