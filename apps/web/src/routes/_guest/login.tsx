import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { z } from "zod";
import { safeNextPath } from "@/features/auth/auth-redirect";
import { LoginPage } from "@/features/auth/components/login-page";

export const Route = createFileRoute("/_guest/login")({
  validateSearch: z.object({ next: z.string().optional() }),
  head: () => ({ meta: [{ title: "Log in | Panel" }] }),
  component: LoginRoute,
});

function LoginRoute() {
  const { next } = Route.useSearch();
  const navigate = useNavigate();
  return <LoginPage onLoggedIn={() => void navigate({ href: safeNextPath(next), replace: true })} />;
}
