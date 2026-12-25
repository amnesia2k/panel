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

export function NeovimReleaseGuide() {
  return (
    <HelpGuide title="Need help? The official Neovim release">
      <p>
        Downloads Neovim from its GitHub release, checks it against a checksum built into the panel, unpacks it into{" "}
        <code>/opt/nvim</code> and links <code>/usr/local/bin/nvim</code> to it. That comes before the distribution&apos;s{" "}
        <code>/usr/bin/nvim</code> on PATH, which stays installed. Undo removes the release and the link.
      </p>
      <Note>Open a new terminal, then check which one runs:</Note>
      <Command text="nvim --version | head -1" />
    </HelpGuide>
  );
}

export function NvimConfigGuide({ values }: GuideContext) {
  const user = valueOr(values, "user", "the account");
  return (
    <HelpGuide title="Need help? A Neovim starter config">
      <p>
        Clones the starter into <code>~/.config/nvim</code> for <code>{user}</code>, at a commit the panel has pinned. A config
        already there is moved to <code>~/.config/nvim.before-panel</code>; undo puts it back.
      </p>
      <p>
        The first time {user} runs <code>nvim</code>, the plugins download (it needs the internet, and takes a minute). It needs
        Neovim 0.10 or newer: install the official release first if <code>nvim --version</code> says 0.9.
      </p>
      <Command text="nvim" />
    </HelpGuide>
  );
}

export function HtopConfigGuide({ values }: GuideContext) {
  const user = valueOr(values, "user", "the account");
  return (
    <HelpGuide title="Need help? htop settings">
      <p>
        Changes only the settings you pick in <code>{user}</code>&apos;s <code>~/.config/htop/htoprc</code>, written as that
        account. Every other line stays as htop wrote it, in the format its version reads. keep leaves a setting alone. Undo on
        the job page puts the old file back.
      </p>
      <Warning>
        Quit htop first if it is open for this account: htop saves its own settings when it quits, over these. If the file changed
        after the preview, the job stops and asks you to preview again.
      </Warning>
      <Note>No settings file yet? Open htop once and quit it with q, then come back:</Note>
      <Command text="htop" />
    </HelpGuide>
  );
}
