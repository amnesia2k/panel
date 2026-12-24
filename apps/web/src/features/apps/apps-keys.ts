/** Query keys for Apps. */
export const appsKeys = {
  all: ["apps"] as const,
  list: () => [...appsKeys.all, "list"] as const,
  others: () => [...appsKeys.all, "others"] as const,
  accounts: () => [...appsKeys.all, "accounts"] as const,
  ports: () => [...appsKeys.all, "ports"] as const,
  logs: (name: string, lines: number) => [...appsKeys.all, "logs", name, lines] as const,
};
