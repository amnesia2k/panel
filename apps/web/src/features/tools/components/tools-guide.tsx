import { Command, GuideHeading, HelpGuide, Note } from "@/components/help/help-guide";
import type { Tool } from "../tools-contracts";

/** The Tools page: what the cards mean. */
export function ToolsGuide() {
  return (
    <HelpGuide title="Need help? Tools">
      <p>
        Each card is one command-line tool: whether it is installed, its version, and where it came from. Open a card to
        install or remove that tool on its own; every change is previewed first and can be undone from its job page.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li><strong>From your distribution&apos;s packages</strong>: installed with apt. Panel can update, remove and reinstall it.</li>
        <li><strong>Installed by hand</strong> or <strong>as a snap</strong>: put there another way. Panel leaves it alone.</li>
      </ul>
      <Note>Removing a tool never takes other software with it: when something else needs it, the preview says so and stops.</Note>
    </HelpGuide>
  );
}

/** One tool's guide, written from what the helper says about it. */
export function ToolGuide({ tool }: { tool: Tool }) {
  return (
    <HelpGuide title={`Need help? ${tool.name}`}>
      <p>{tool.about}</p>
      {tool.examples.length > 0 ? (
        <>
          <GuideHeading>Try first</GuideHeading>
          {tool.examples.map((example) => (
            <Command key={example.command} text={example.command} label={example.what} />
          ))}
        </>
      ) : null}
      <GuideHeading>By hand over SSH</GuideHeading>
      <Command text={`sudo apt-get install ${tool.package}`} label="Install" />
      <Command text={`sudo apt-get remove ${tool.package}`} label="Remove (read what apt lists before you say yes)" />
    </HelpGuide>
  );
}

/** What the config editor does, per tool where it matters. */
export function ToolConfigGuide({ tool }: { tool: Tool }) {
  return (
    <HelpGuide title={`Need help? ${tool.name} config files`}>
      <p>
        These are the files {tool.name} reads from an account&apos;s home folder. Edit one and save: the panel writes it as that
        account, keeps its permissions, and keeps the previous version as a backup on the server (the last 10, readable by root
        only). A file kept as a link to a dotfiles folder stays a link.
      </p>
      <p>
        If the file changed since you opened it (over SSH, or in another tab), saving is refused rather than overwriting it. Open
        the current version and make your change again.
      </p>
      {tool.id === "htop" ? <Note>htop rewrites this file when it quits. Close every running htop before you save, or it puts its own settings back.</Note> : null}
      {tool.id === "tmux" ? <Command text="tmux source-file ~/.tmux.conf" label="Load the new settings in a running tmux" /> : null}
      {tool.id === "git" ? <Command text="git config --global --list" label="Check what git reads now" /> : null}
      {tool.id === "neovim" ? (
        <Note>
          Neovim reads <code>~/.config/nvim/init.lua</code> first; starter configs such as LazyVim load the rest from{" "}
          <code>lua/config</code> and <code>lua/plugins</code>. Restart nvim to see a change.
        </Note>
      ) : null}
      <GuideHeading>Put a backup back over SSH</GuideHeading>
      <Command text="sudo ls /var/lib/panel/tool-config-backups/<account>/" label="The backups, newest last" />
    </HelpGuide>
  );
}
