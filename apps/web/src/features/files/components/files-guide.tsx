import { GuideHeading, HelpGuide } from "@/components/help/help-guide";

/** The file browser: what it shows and what it never does. */
export function FilesGuide() {
  return (
    <HelpGuide title="Need help? Browsing an app's files">
      <p>
        Look through an app's folder and read its files, without SSH. Browsing changes nothing. To change a file, use{" "}
        <strong>Edit this file</strong> or <strong>Open the editor</strong>: it saves as the folder's owner and keeps a backup (its
        own guide explains). Git commit and push come later.
      </p>
      <GuideHeading>What to know</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>Folders in <code>/var/www</code> and <code>/srv</code>, and folders apps run from, can be opened. Nothing else on the server.</li>
        <li>
          Files that usually hold passwords or keys (<code>.env</code>, <code>*.pem</code>, <code>*.key</code>, Git's config) are
          marked with a lock and ask for your password again before they open.
        </li>
        <li>A link that points outside the app's folder isn't followed.</li>
        <li>Big files show their first 1 MB; binary files (images, archives) aren't shown.</li>
        <li>Long lines run off to the right; Wrap folds them to fit. The choice is remembered in this browser.</li>
      </ul>
    </HelpGuide>
  );
}
