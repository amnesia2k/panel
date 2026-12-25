import { queryOptions, useQuery } from "@tanstack/react-query";
import { getTools } from "./tools-api";

export const toolsQueryOptions = () => queryOptions({ queryKey: ["tools"] as const, queryFn: ({ signal }) => getTools(signal) });

export function useTools() {
  return useQuery(toolsQueryOptions());
}
