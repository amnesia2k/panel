import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, Link, Outlet } from "@tanstack/react-router";
import { ErrorState } from "@/components/ui/state-panels";

/** What every route can read from the router context. */
export interface RouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
  notFoundComponent: NotFound,
  errorComponent: ({ error }) => (
    <div className="p-6">
      <ErrorState message={error instanceof Error ? error.message : "Something went wrong."} />
    </div>
  ),
});

function NotFound() {
  return (
    <div className="mx-auto flex max-w-md flex-col items-start gap-3 p-10">
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="text-sm text-muted-foreground">This page doesn't exist on your panel.</p>
      <Link to="/" className="text-sm font-medium text-signal-strong underline-offset-4 hover:underline">
        Back to the dashboard
      </Link>
    </div>
  );
}
