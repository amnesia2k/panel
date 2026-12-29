import { Link } from "@tanstack/react-router";
import { KeyRound } from "lucide-react";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { linkButton } from "@/components/ui/link-styles";
import { useSession } from "@/features/auth/auth-hooks";
import { PasswordForm } from "./password-form";
import { TwoFactorSection } from "./two-factor-section";

/** Settings › Your account: the password and two-step login. */
export function AccountPanel() {
  const session = useSession();
  return (
    <Panel>
      <PanelHeader title={session.data ? `Your account (${session.data.user})` : "Your account"} />
      <PanelBody className="flex flex-col gap-6 text-sm">
        <PasswordForm />
        <hr className="border-border" />
        <TwoFactorSection />
        <hr className="border-border" />
        <section aria-label="SSH keys" className="flex flex-col gap-2">
          <h3 className="font-medium">SSH keys</h3>
          <p className="text-muted-foreground">Log in to this server from a terminal with a key instead of your password, step by step.</p>
          <div>
            <Link to="/setup/ssh-access" className={linkButton}>
              <KeyRound aria-hidden className="h-4 w-4" />
              Add an SSH key
            </Link>
          </div>
        </section>
      </PanelBody>
    </Panel>
  );
}
