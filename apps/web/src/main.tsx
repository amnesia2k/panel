import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/space-grotesk";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { basePath } from "@/lib/base-path";
import { createAppQueryClient } from "@/lib/query-client";
import { applyTheme, readTheme } from "@/lib/theme";
import { routeTree } from "./routeTree.gen";
import "./styles.css";

applyTheme(readTheme());

const queryClient = createAppQueryClient();
const router = createRouter({
  routeTree,
  basepath: basePath() || "/",
  context: { queryClient },
  defaultPreload: "intent",
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("index.html is missing #root");

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
