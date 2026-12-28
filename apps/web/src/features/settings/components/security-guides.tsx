import { Command, GuideHeading, HelpGuide, Note, Warning } from "@/components/help/help-guide";

/** Your password: what changing it changes. */
export function PasswordGuide() {
  return (
    <HelpGuide title="Need help? Your password">
      <p>
        This is your account's password on the server, the same one SSH and <code>sudo</code> ask for. Changing it here changes it
        everywhere, and logs out your other panel sessions; this one stays.
      </p>
      <p>Over SSH the same change is:</p>
      <Command text="passwd" />
      <Note>Forgot it? An admin can set a new one under "Other accounts", or over SSH:</Note>
      <Command text="sudo passwd USERNAME" />
    </HelpGuide>
  );
}

/** Two-step login: apps, recovery codes, and the way back in. */
export function TwoFactorGuide() {
  return (
    <HelpGuide title="Need help? Two-step login">
      <p>
        With two-step login on, logging in to the panel needs your password and a 6-digit code from an authenticator app on your
        phone (Google Authenticator, Microsoft Authenticator, Aegis, 1Password, Bitwarden). A stolen password alone no longer gets in.
        It covers the panel only, not SSH.
      </p>
      <GuideHeading>Recovery codes</GuideHeading>
      <p>
        Setup shows ten recovery codes once. Each one works instead of a code, one time, for when the phone is lost. Keep them in a
        password manager or on paper, not on the phone.
      </p>
      <GuideHeading>Lost the phone and the codes</GuideHeading>
      <p>An admin can turn it off for you under "Other accounts". If you're the only admin, over SSH:</p>
      <Command text="sudo rm /var/lib/panel/totp/USERNAME.json" />
      <Warning>Codes depend on the time. If they never match, check the phone's clock is set automatically.</Warning>
    </HelpGuide>
  );
}

/** Sessions: what one is and when to end it. */
export function SessionsGuide() {
  return (
    <HelpGuide title="Need help? Sessions">
      <p>
        Each browser logged in to the panel is a session. One ends by itself after 30 minutes without use, or 12 hours after logging in.
        If you see one you don't recognise, end it and change your password.
      </p>
      <Note>Ending a session only logs that browser out of the panel. It doesn't touch SSH sessions on the server.</Note>
    </HelpGuide>
  );
}

/** Other accounts: an admin helping someone back in. */
export function OtherAccountsGuide() {
  return (
    <HelpGuide title="Need help? Other accounts">
      <p>
        For when someone is locked out. Setting a password changes it for SSH and <code>sudo</code> too, and logs them out of the
        panel everywhere; tell them the new one another way than the panel. Turning off two-step login lets them log in with only
        their password, and they can set it up again.
      </p>
      <Note>Root and service accounts (www-data, postgres) are refused: their passwords are not the panel's to set.</Note>
    </HelpGuide>
  );
}

/** Access: the IP allowlist and its lockout guard. */
export function AllowlistGuide() {
  return (
    <HelpGuide title="Need help? Who can reach the panel">
      <p>
        With addresses listed, only they reach the panel at all: everyone else gets a refusal before the login page. Empty, every
        address may try to log in. Use single addresses (<code>203.0.113.7</code>) or ranges (<code>10.0.0.0/8</code>,{" "}
        <code>2001:db8::/32</code>), one per line.
      </p>
      <p>
        A list without the address you're on now is refused, so you can't lock yourself out from here. Home connections often change
        address; a range from your provider, or a VPN with a fixed address, is safer than one address.
      </p>
      <Warning>Locked out anyway (your address changed)? Over SSH, clear the list and restart the panel:</Warning>
      <Command text="sudo sed -i 's/^ip_allowlist = .*/ip_allowlist = []/' /etc/panel/config.toml && sudo systemctl restart panel-api" />
    </HelpGuide>
  );
}

/** Root login to the panel: what the switch changes, what protects root, the way back. */
export function RootLoginGuide() {
  return (
    <HelpGuide title="Need help? Root login to the panel">
      <p>
        This only decides whether <code>root</code> can log in to this panel. SSH is separate: root logging in over SSH is{" "}
        <code>PermitRootLogin</code>, which Server setup › Secure SSH turns off. Each is its own choice.
      </p>
      <p>
        While root may log in, it has the same protections as everyone: the claim token on a fresh install, login limits that slow
        down password guessing, and two-step login if you turn it on as root (Settings › Your account).
      </p>
      <p>
        Turning it off is refused until another admin account (in the sudo group, with a password) can log in, so you can't lock
        everyone out. It logs root out of the panel straight away.
      </p>
      <Warning>Turned it off and can't log in as anyone else? Over SSH, turn it back on (this logs everyone out once):</Warning>
      <Command text="sudo panelctl allow-root on" />
    </HelpGuide>
  );
}

/** The audit log: what's in it and where it lives. */
export function AuditGuide() {
  return (
    <HelpGuide title="Need help? The audit log">
      <p>
        Every login (and failed one), every change an admin makes and every password check before a risky action is written here by
        the panel's root helper, so the panel's web side can neither add to it nor erase it. Filter by action ("login", "recipe.",
        "account.") or account.
      </p>
      <p>The full file, older than what's shown here included:</p>
      <Command text="sudo tail -n 50 /var/lib/panel/audit.log" />
    </HelpGuide>
  );
}
