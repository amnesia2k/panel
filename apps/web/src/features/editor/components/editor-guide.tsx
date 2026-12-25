import { Command, GuideHeading, HelpGuide, Note, Warning } from "@/components/help/help-guide";

/** The code editor: what saving does, how to get a file back, and why it's a last resort. */
export function EditorGuide() {
  return (
    <HelpGuide title="Need help? Editing an app's files">
      <p>
        Open files from the tree, edit them in tabs, and press <kbd>Ctrl</kbd>+<kbd>S</kbd> (<kbd>⌘</kbd>+<kbd>S</kbd> on a Mac) to save.
        It is VS Code's editor: <kbd>F1</kbd> opens the command palette, <kbd>Ctrl</kbd>+<kbd>F</kbd> finds and replaces, <kbd>Alt</kbd>+click
        adds a cursor.
      </p>
      <GuideHeading>What saving does</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>The file is written as the folder's owner, never as root, so it keeps the owner the app expects. Folders owned by root can't be edited here.</li>
        <li>The previous version is kept on the server, root-only, the last 10 per file.</li>
        <li>If the file changed since you opened it (a deploy, someone over SSH, another tab), the save is refused. Copy your changes, reopen the file, and apply them again.</li>
        <li>Files that usually hold passwords or keys (<code>.env</code>, <code>*.pem</code>) ask for your password again. Their contents are never logged; the audit log records who saved which file.</li>
        <li>Nothing inside <code>.git</code> can be changed, and only empty folders can be deleted.</li>
      </ul>
      <GuideHeading>Getting a version back</GuideHeading>
      <p>The backups are under the panel's state folder, named by the time of each save:</p>
      <Command text="sudo ls /var/lib/panel/file-backups/" />
      <Command text="sudo cp /var/lib/panel/file-backups/<folder>/<file>/<time> /var/www/app/<file>" label="Copy one back" />
      <GuideHeading>Git</GuideHeading>
      <p>
        In a Git checkout, changed files are marked in the tree (M changed, U new, D deleted) and "Changes since commit" shows the
        difference from the last commit. The app's next deploy refuses to pull while tracked files have uncommitted changes, so commit
        the fix to the repository too, or discard it on the server:
      </p>
      <Command text="git -C /var/www/app status" />
      <Command text="git -C /var/www/app checkout -- ." label="Discard the server's changes (careful)" />
      <Warning>
        Editing on the server is a last resort. The next deploy replaces what you change here, so the lasting fix is a commit to the
        repository and a deploy.
      </Warning>
      <GuideHeading>Squiggles and formatting</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          When the folder has <code>node_modules</code>, the editor starts the project's own TypeScript and ESLint (the pills above
          the editor): real type errors across the project, lint warnings, completion, hover and Ctrl+click to open a definition.
          They run as the folder's owner, never root, capped at 1.5 GB (TypeScript) and 768 MB (ESLint), and stop after 20 minutes
          without edits.
        </li>
        <li>
          A pill that says <strong>off</strong> tells you why: no <code>node_modules</code> (run <code>npm install</code> or{" "}
          <code>bun install</code> in the folder first), no <code>typescript</code> or <code>eslint</code> package, a folder owned by
          root, or too many running already. <strong>Turn on again</strong> restarts them. Without them, squiggles come from the
          project's <code>tsconfig.json</code> on the open files only. Files over 256 KB aren't sent to the servers.
        </li>
        <li>
          JSON and YAML files with a known shape (<code>package.json</code>, <code>tsconfig.json</code>, Compose files, GitHub
          workflows) are checked against their schema.
        </li>
        <li>
          Format uses Prettier with the project's <code>.prettierrc</code> (JSON or YAML). A <code>prettier.config.js</code> is code,
          which the panel never runs, so Prettier's defaults are used instead. Format on save is off until you turn it on.
        </li>
        <li>Indents and line endings follow the project's <code>.editorconfig</code>.</li>
      </ul>
      <Note>
        ESLint runs the project's <code>eslint.config.js</code>, which is code. It runs as the folder's owner, so it can only do
        what that user could; only open folders whose code you trust.
      </Note>
      <Note>On a phone the plain editor opens instead (Monaco is hard to use by touch). The button above the editor switches either way.</Note>
    </HelpGuide>
  );
}
