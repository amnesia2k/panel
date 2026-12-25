import { HelpGuide, Note } from "@/components/help/help-guide";

/** Settings › Your account and terminal's guide. */
export function TerminalGuide() {
  return (
    <HelpGuide title="Need help? Your account and terminal">
      <p>
        Each item opens a form for your account; admins can pick another one. Root&apos;s account is never changed from here.
        Preview shows the exact changes, and the job page has an Undo.
      </p>
      <Note>
        Changes to shell files go into a block between <code># &gt;&gt;&gt; panel</code> lines, so your own lines in{" "}
        <code>~/.bashrc</code> and <code>~/.zshrc</code> stay as they are.
      </Note>
    </HelpGuide>
  );
}
