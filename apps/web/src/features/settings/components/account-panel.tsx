import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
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
      </PanelBody>
    </Panel>
  );
}
