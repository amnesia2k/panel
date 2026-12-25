/** Query keys for Services. */
export const servicesKeys = {
  all: ["services"] as const,
  list: () => [...servicesKeys.all, "list"] as const,
  detail: (name: string, lines: number) => [...servicesKeys.all, "detail", name, lines] as const,
};
