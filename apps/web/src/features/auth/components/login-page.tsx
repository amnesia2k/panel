import { SITE } from "@/lib/site";
import { LoginForm } from "./login-form";
import { LoginHelp } from "./login-help";

interface LoginPageProps {
  onLoggedIn: () => void;
}

/** The whole login screen. */
export function LoginPage({ onLoggedIn }: LoginPageProps) {
  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <div className="flex w-full max-w-md flex-col gap-6 rounded-xl border border-border bg-surface p-6 shadow-sm">
        <div>
          <p className="font-mono text-xs uppercase tracking-widest text-signal-strong">{SITE.name}</p>
          <h1 className="mt-1 text-2xl font-semibold">Log in to your server</h1>
          <p className="mt-1 text-sm text-muted-foreground">Use the same username and password you use for SSH.</p>
        </div>
        <LoginForm onLoggedIn={onLoggedIn} />
        <LoginHelp />
      </div>
    </main>
  );
}
