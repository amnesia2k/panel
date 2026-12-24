import { Command, GuideHeading, HelpGuide, Note } from "@/components/help/help-guide";

/**
 * The questions people have at the login screen, before they can reach any
 * other help: which password, where the token is, why root is refused.
 */
export function LoginHelp() {
  return (
    <HelpGuide title="Can't log in? Help with each case">
      <GuideHeading>Which username and password?</GuideHeading>
      <p>
        An account on this server (a Linux user), with its password: the same pair that works for <code>ssh</code> and{" "}
        <code>sudo</code>. Panel has no accounts of its own. Accounts in the sudo, admin or wheel group get full access;
        any other account can only look.
      </p>
      <Note>
        Only ever logged in over SSH with a key? The account may have no password yet. Set one from an SSH session:{" "}
        <code>sudo passwd your-username</code>.
      </Note>

      <GuideHeading>It asks for a claim token</GuideHeading>
      <p>
        The first login needs the token the installer printed at the end, under “Claim token”. It proves you are the
        person who installed Panel. Lost it? Read it again from an SSH session on the server:
      </p>
      <Command text="sudo cat /var/lib/panel/claim-token" />
      <Command label="Or make a new one (the old one stops working):" text="sudo panelctl reset-token" />

      <GuideHeading>Root is refused</GuideHeading>
      <p>
        On purpose: a web login for root is the first thing attackers try. Log in as your admin user instead. A brand-new
        server with only root is the exception: root may log in with the claim token, just to create that admin user.
      </p>

      <GuideHeading>“Too many attempts”</GuideHeading>
      <p>
        After 5 wrong passwords for one username, or 10 from one address, logins pause for 30 seconds, then longer after
        each new failure (up to 15 minutes). Wait, then try again carefully: Caps Lock and keyboard layout are the usual
        culprits.
      </p>

      <GuideHeading>Forgot the password</GuideHeading>
      <p>Log in over SSH (with a key, or as another admin) and set a new one:</p>
      <Command text="sudo passwd your-username" />
      <Note>
        No way in over SSH? Use your VPS provider's web console (often called VNC, Console or Rescue) in its control panel.
      </Note>

      <GuideHeading>Lost the panel's address, or it doesn't load</GuideHeading>
      <Command label="Shows the panel's address:" text="sudo panelctl url" />
      <Command label="Shows whether its services are running:" text="sudo panelctl status" />
      <Command label="Checks everything and says what is wrong:" text="sudo panelctl doctor" />
      <Note>
        The browser warns about the certificate on first visit: Panel makes its own until a domain is set. Check that the
        address is the one the installer printed, then continue.
      </Note>
    </HelpGuide>
  );
}
