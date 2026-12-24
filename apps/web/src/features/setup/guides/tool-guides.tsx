import { Command, HelpGuide, Note, Warning } from "@/components/help/help-guide";
import { valueOr, type GuideContext } from "./guide-context";

export function ToolGuide({ values }: GuideContext) {
  const pkg = valueOr(values, "tool", "the tool");
  return (
    <HelpGuide title="Need help? Installing one tool">
      <p>
        Installs <code>{pkg}</code> from your distribution&apos;s packages. Preview first: it lists exactly what apt will add.
        Undo on the job page removes it again.
      </p>
      <Note>Over SSH, the same is:</Note>
      <Command text={`sudo apt-get install ${pkg}`} />
    </HelpGuide>
  );
}

export function ToolRemoveGuide({ values }: GuideContext) {
  const pkg = valueOr(values, "tool", "the tool");
  return (
    <HelpGuide title="Need help? Removing one tool">
      <p>
        Removes <code>{pkg}</code>, keeping its settings files, so installing it again brings it back as it was. Undo on the job
        page installs it again.
      </p>
      <Warning>
        When other software needs this tool (on Ubuntu, <code>ubuntu-server</code> needs curl, git and others), the preview stops
        and nothing is removed. Leave it installed: it costs a few megabytes.
      </Warning>
      <Note>Over SSH, read the list apt prints before you answer yes:</Note>
      <Command text={`sudo apt-get remove ${pkg}`} />
    </HelpGuide>
  );
}

export function GitConfigGuide({ values }: GuideContext) {
  const user = valueOr(values, "user", "you");
  return (
    <HelpGuide title="Need help? Git settings">
      <p>
        Sets git&apos;s global settings for <code>{user}</code> by running <code>git config --global</code> as that account. Empty
        fields keep what is set now; undo on the job page puts the old values back.
      </p>
      <Note>Check them over SSH, logged in as that account:</Note>
      <Command text="git config --global --list" />
    </HelpGuide>
  );
}

export function TmuxConfigGuide({ values }: GuideContext) {
  const user = valueOr(values, "user", "the account");
  return (
    <HelpGuide title="Need help? tmux settings">
      <p>
        Writes <code>~/.tmux.conf</code> for <code>{user}</code>. A file already there is backed up first, and undo puts it back.
        Sessions already running pick it up after this:
      </p>
      <Command text="tmux source-file ~/.tmux.conf" />
    </HelpGuide>
  );
}

export function VimConfigGuide({ values }: GuideContext) {
  const user = valueOr(values, "user", "the account");
  return (
    <HelpGuide title="Need help? Vim settings">
      <p>
        Writes a starter <code>~/.vimrc</code> for <code>{user}</code>: syntax colours, line numbers and spaces for indenting. A
        file already there is backed up first, and undo puts it back. It takes effect the next time Vim starts.
      </p>
    </HelpGuide>
  );
}
