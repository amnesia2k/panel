import { Command, GuideHeading, HelpGuide, Note, Warning } from "@/components/help/help-guide";

/** Need help? on the terminal page: brief, with the commands people look for. */
export function TerminalPageGuide() {
  return (
    <HelpGuide title="Using the terminal">
      <p>
        This is your own account on the server, the same as <code>ssh you@server</code>: your login shell with your prompt theme, aliases and
        default editor. It has exactly your account's permissions.
      </p>

      <GuideHeading>First commands</GuideHeading>
      <Command text="pwd" label="Where am I?" />
      <Command text="ls -la" label="What's in this folder, hidden files included" />
      <Command text="cd /var/www" label="Go to a folder (cd on its own goes home)" />
      <Command text="nano notes.txt" label="Edit a file (Ctrl+O saves, Ctrl+X quits)" />
      <Command text="exit" label="Close the shell" />

      <GuideHeading>Copy and paste</GuideHeading>
      <p>
        Selecting text copies it. Ctrl+Shift+C copies, Ctrl+Shift+V pastes, and right-click copies the selection or pastes. Pasting more than
        one line asks first. Ctrl+Shift+F finds text.
      </p>
      <p>
        Ctrl+W, Ctrl+T and Ctrl+N belong to the browser in a normal tab (close tab, new tab, new window). Use Full screen, where Chrome and Edge
        hand them to the terminal (nano's Ctrl+W search, vim's Ctrl+W window keys), or install the panel as an app.
      </p>

      <GuideHeading>sudo</GuideHeading>
      <p>
        Admins can put <code>sudo</code> in front of a command to run it as root; it asks for your password inside the terminal, as over SSH.
        Other accounts can't.
      </p>

      <GuideHeading>Jobs that must keep running</GuideHeading>
      <p>
        A reload or a dropped connection keeps the shell for 15 minutes. After that, or when you log out, the terminal closes and everything
        started in it stops, tmux included. For a job that must keep running, connect over SSH and use tmux there:
      </p>
      <Command text="tmux new -s work" label="Start a session named work (over SSH)" />
      <Note>Detach with Ctrl+B, then D. It keeps running after you disconnect.</Note>
      <Command text="tmux attach -t work" label="Back to it later, over SSH" />

      <GuideHeading>Prompt icons look like boxes?</GuideHeading>
      <p>
        Themes such as Powerlevel10k draw icons from a Nerd Font. The terminal ships MesloLGS NF and uses it by default, so they draw with
        nothing installed on your computer. Picking another font in the terminal's settings shows boxes instead.
      </p>

      <GuideHeading>Before you paste a command from the internet</GuideHeading>
      <Warning>
        Read it first. The terminal warns before <code>rm -rf</code>, <code>chmod -R 777</code>, <code>curl … | sh</code> and anything run as
        root, but it can't tell what a command really does. In a root shell (the red bar), every command has full control of the server.
      </Warning>
    </HelpGuide>
  );
}
