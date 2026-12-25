import { Command, GuideHeading, HelpGuide, Note, Warning } from "@/components/help/help-guide";
import { valueOr, type GuideContext } from "./guide-context";

export function UserShellGuide({ values }: GuideContext) {
  const user = valueOr(values, "user", "the account");
  const shell = valueOr(values, "shell", "zsh");
  return (
    <HelpGuide title="Need help? Default shell">
      <p>
        Makes <code>{shell}</code> the login shell of <code>{user}</code> (installing it first if needed). It takes effect at
        their next SSH login. Undo on the job page puts the old shell back.
      </p>
      <Note>Check it, or change it over SSH:</Note>
      <Command text={`getent passwd ${user} | cut -d: -f7`} />
      <Command text={`sudo usermod --shell /usr/bin/${shell === "bash" ? "bash" : "zsh"} ${user}`} />
    </HelpGuide>
  );
}

export function DefaultEditorGuide({ values }: GuideContext) {
  const editor = valueOr(values, "editor", "nano");
  const command = editor === "neovim" ? "nvim" : editor;
  return (
    <HelpGuide title="Need help? Default editor">
      <p>
        Sets <code>EDITOR</code> and <code>VISUAL</code> to <code>{command}</code> in Panel&apos;s block of <code>~/.bashrc</code>{" "}
        (and <code>~/.zshrc</code>), and git&apos;s <code>core.editor</code>. Ticking the server option also changes the system
        default that <code>sudoedit</code>, <code>crontab -e</code> and <code>visudo</code> use. Undo puts each back.
      </p>
      <Note>Over SSH, the server-wide part is:</Note>
      <Command text="sudo update-alternatives --config editor" />
      {editor === "neovim" ? (
        <Note>This installs the distribution&apos;s neovim if it&apos;s missing. For the newer official release, see Tools › Neovim.</Note>
      ) : null}
    </HelpGuide>
  );
}

export function UserRenameGuide({ values }: GuideContext) {
  const user = valueOr(values, "user", "old");
  const name = valueOr(values, "name", "new");
  return (
    <HelpGuide title="Need help? Changing a username">
      <p>
        Renames <code>{user}</code> to <code>{name}</code>: the home folder moves to <code>/home/{name}</code>, its own group and
        crontab are renamed, and it stays in every group it was in (sudo too). Files keep their owner, since the account&apos;s
        number doesn&apos;t change.
      </p>
      <Warning>
        Log the account out of SSH and stop its programs first: the preview refuses while anything runs as it. Its Panel login
        ends, so log in again with the new name. Paths that spell out the old home folder (in scripts, app settings or sudo
        rules) need changing by hand; the preview lists sudo rules that name it.
      </Warning>
      <Note>Over SSH, logged in as another admin:</Note>
      <Command text={`sudo usermod --login ${name} --home /home/${name} --move-home ${user} && sudo groupmod --new-name ${name} ${user}`} />
    </HelpGuide>
  );
}

export function ZshSetupGuide({ values }: GuideContext) {
  const theme = valueOr(values, "theme", "robbyrussell");
  return (
    <HelpGuide title="Need help? Zsh setup">
      <p>
        Clones Oh My Zsh, the theme and the plugins into <code>~/.oh-my-zsh</code> as the account, each at a version checked by
        Panel, and loads them from Panel&apos;s block at the top of <code>~/.zshrc</code>. The rest of the file stays; undo
        deletes what was cloned and puts the old <code>~/.zshrc</code> back.
      </p>
      <Note>It shows once zsh is the account&apos;s shell (Default shell). Start a new SSH session, or run:</Note>
      <Command text="exec zsh" />
      {theme === "powerlevel10k" ? (
        <>
          <Note>Powerlevel10k asks how it should look the first time; run it again any time with:</Note>
          <Command text="p10k configure" />
        </>
      ) : null}
      <NerdFontSteps />
    </HelpGuide>
  );
}

/** The Nerd Font Powerlevel10k and agnoster draw their symbols from: installed on your computer, not the server. */
function NerdFontSteps() {
  return (
    <>
      <GuideHeading>Seeing boxes or question marks? Install a Nerd Font</GuideHeading>
      <p>
        The font lives on the computer you connect from. Install <strong>MesloLGS NF</strong> (Powerlevel10k&apos;s pick) from{" "}
        <code>github.com/romkatv/powerlevel10k#fonts</code>, then choose it in your terminal&apos;s settings.
      </p>
      <p>
        <strong>Windows:</strong> download the four .ttf files, right-click › Install, then in Windows Terminal open Settings ›
        your profile › Appearance › Font face.
      </p>
      <p>
        <strong>macOS:</strong> with Homebrew, then pick it in Terminal or iTerm2 › Settings › Profiles › Font:
      </p>
      <Command text="brew install --cask font-meslo-lg-nerd-font" />
      <p>
        <strong>Linux:</strong> copy the .ttf files into <code>~/.local/share/fonts</code>, refresh the font cache, then pick it
        in your terminal&apos;s preferences:
      </p>
      <Command text="fc-cache -f" />
    </>
  );
}

export function TerminalProfileGuide({ values }: GuideContext) {
  const user = valueOr(values, "user", "the account");
  return (
    <HelpGuide title="Need help? Prompt, aliases and PATH">
      <p>
        Writes your choices into Panel&apos;s block of <code>{user}</code>&apos;s <code>~/.bashrc</code> (and <code>~/.zshrc</code>{" "}
        when there is one), between two <code># &gt;&gt;&gt; panel</code> lines. Nothing outside the block changes; empty fields
        remove their lines, and undo puts the old file back.
      </p>
      <Note>New shells pick it up. In one that is already open:</Note>
      <Command text="source ~/.bashrc" />
      <Note>
        Values are written in single quotes, so <code>$HOME</code> in a variable stays as typed. For folders under your home in
        PATH, write <code>~/bin</code>.
      </Note>
    </HelpGuide>
  );
}

export function LoginMessageGuide() {
  return (
    <HelpGuide title="Need help? Login message">
      <p>
        Ubuntu builds the message from the scripts in <code>/etc/update-motd.d</code>. Hiding a part takes away its execute bit;
        the file stays, so it can be shown again (or undone from the job page). The health part is Panel&apos;s own script, run at
        each login: name, uptime, load, memory and disk.
      </p>
      <Note>See the message without logging out:</Note>
      <Command text="run-parts /etc/update-motd.d" />
      <Note>By hand, hiding one part:</Note>
      <Command text="sudo chmod -x /etc/update-motd.d/50-motd-news" />
    </HelpGuide>
  );
}

export function DotfilesGuide({ values }: GuideContext) {
  const user = valueOr(values, "user", "the account");
  return (
    <HelpGuide title="Need help? Dotfiles from Git">
      <p>
        Reads the repository as <code>{user}</code> without running anything from it, and previews each dotfile at its top level
        (<code>.bashrc</code>, <code>.vimrc</code>, <code>.gitconfig</code> ...) with what changes. Applying copies exactly those
        files; a file it replaces is backed up, and undo puts it back. Folders like <code>.config</code> are listed as skipped.
      </p>
      <Note>A private repository needs {user}&apos;s SSH key added to it as a read-only deploy key. The key, made if missing:</Note>
      <Command text={`sudo -u ${user} sh -c 'test -f ~/.ssh/id_ed25519 || ssh-keygen -t ed25519 -N "" -f ~/.ssh/id_ed25519; cat ~/.ssh/id_ed25519.pub'`} />
      <Warning>Dotfiles can run anything when a shell starts. Import only from a repository you trust.</Warning>
    </HelpGuide>
  );
}
