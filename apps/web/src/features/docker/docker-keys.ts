/** Query keys for Docker. */
export const dockerKeys = {
  all: ["docker"] as const,
  overview: () => [...dockerKeys.all, "overview"] as const,
  stats: () => [...dockerKeys.all, "stats"] as const,
  logs: (id: string, lines: number) => [...dockerKeys.all, "logs", id, lines] as const,
};
