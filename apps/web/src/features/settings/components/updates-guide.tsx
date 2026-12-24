import { Command, GuideHeading, HelpGuide, Note } from "@/components/help/help-guide";

/** Updating the panel: what changes, what never does, and the way in when the page won't open. */
export function UpdatesGuide() {
  return (
    <HelpGuide title="Need help? What an update does">
      <p>
        An update installs the new release of the panel next to the running one, backs up the panel's database, switches over and
        restarts only the panel's two services. Everyone is logged out. If the new release doesn't answer within two minutes, the
        old one is put back by itself.
      </p>
      <GuideHeading>What it never touches</GuideHeading>
      <p>
        Your apps, sites, databases, Docker, Nginx and every other program on the server keep running. The panel's config,
        certificate and audit log are kept as they are.
      </p>
      <GuideHeading>If the panel won't open</GuideHeading>
      <p>Over SSH, the same update, or a repair of the running release:</p>
      <Command text="sudo panelctl update" />
      <Command text="sudo panelctl repair" />
      <Note>
        Releases are signed; the installer refuses one whose signature doesn't match. To stop the daily check, set{" "}
        <code>check = false</code> under <code>[updates]</code> in <code>/etc/panel/config.toml</code>.
      </Note>
    </HelpGuide>
  );
}
