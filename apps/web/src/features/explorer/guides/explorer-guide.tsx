import { Command, GuideHeading, HelpGuide, Note, Warning } from "@/components/help/help-guide";

/** The file explorer: what it is, then the longer topics under their own headings. */
export function ExplorerGuide() {
  return (
    <HelpGuide title="Need help? Files">
      <p>
        Every file on the server, as your account sees it over SSH: what <code>ls</code> can&apos;t open for you, this can&apos;t either. Type a path as you would
        after <code>cd</code> (<code>/etc/nginx</code>, <code>~</code>, <code>..</code>); Tab completes it. Each action shows the command that does the same
        in a terminal.
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          Keys: <kbd>/</kbd> or <kbd>Ctrl</kbd>+<kbd>L</kbd> the path, arrows to move, <kbd>Enter</kbd> to open, <kbd>Backspace</kbd> up a folder,{" "}
          <kbd>F2</kbd> rename, <kbd>Delete</kbd> delete.
        </li>
        <li>
          Several at once: <kbd>Shift</kbd> or <kbd>Ctrl</kbd>+click (on a phone, tap each), then move, delete, change permissions or download them as one
          archive. Each one is checked on its own: one refused (already there, protected) is listed and the rest still go ahead.
        </li>
        <li>The details panel names the site that uses a file or folder (it serves it, forwards to the app there, or it is the site&apos;s config): a change there reaches its visitors.</li>
        <li>Files that may hold passwords or keys ask for your password again, and every read of one is logged.</li>
        <li>Panel&apos;s own secrets (2FA, sessions) are never shown, even as root.</li>
      </ul>

      <GuideHeading>Why &quot;Permission denied&quot;, and View as root</GuideHeading>
      <p>
        Linux checks every folder on the way. The panel says which one stopped you, who owns it and its mode. Usually that is right: other people&apos;s
        homes and <code>/root</code> are private. To look anyway, an admin switches on <strong>View as root</strong>: it asks for your password, lasts 15
        minutes, shows a red bar, and is logged on and off. Root can break things a normal account can&apos;t, so switch it off when done.
      </p>
      <Command label="The same over SSH:" text="sudo ls -la /root" />

      <GuideHeading>Permissions in one minute</GuideHeading>
      <p>
        <code>rwxr-x---</code> is three groups of three: the owner, the group, everyone else. <code>r</code> reads, <code>w</code> changes, <code>x</code>{" "}
        runs a file or enters a folder. As a number each group adds up 4 + 2 + 1: <code>750</code> is <code>rwxr-x---</code>.
      </p>
      <Warning>
        Don&apos;t fix &quot;Permission denied&quot; with <code>chmod 777</code>: it lets every account and every broken-into app change the file. Give the
        right group access instead, for example the web server&apos;s:
      </Warning>
      <Command text="sudo chgrp -R www-data /var/www/site && sudo chmod -R g+rX /var/www/site" />

      <GuideHeading>A map of a Linux server</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li><code>/etc</code>: settings (Nginx in <code>/etc/nginx</code>, SSH in <code>/etc/ssh</code>).</li>
        <li><code>/var/www</code> and <code>/srv</code>: websites and apps. <code>/var/log</code>: logs (they open in Logs).</li>
        <li><code>/home</code>: people&apos;s folders; <code>/root</code> is root&apos;s.</li>
        <li><code>/usr</code>: programs from packages (apt owns it). <code>/opt</code>: apps installed by hand.</li>
        <li><code>/proc</code>, <code>/sys</code>, <code>/dev</code>: the kernel&apos;s view, not files on disk.</li>
        <li>
          <code>/tmp</code> here is the panel helper&apos;s own private one (a safety setting), not the server&apos;s. Look at the real one in a terminal.
        </li>
      </ul>

      <GuideHeading>Before you change a system file</GuideHeading>
      <p>
        Paths that can stop the server or lock you out (<code>/etc/ssh</code>, <code>/etc/sudoers</code>, <code>/boot</code>, <code>/etc/fstab</code>) ask
        you to type their name first; the recipes in Server setup are the safer way to change them. Nginx and SSH settings are tested (
        <code>nginx -t</code>, <code>sshd -t</code>) and put back if a change breaks them. Every save and delete of a file keeps a copy:
      </p>
      <Command text="sudo ls -la /var/lib/panel/file-backups/explorer/" />
      <Note>
        Each file has a folder of copies named by time. To put one back, copy it over the file, then check and reload the service:{" "}
        <code>sudo cp &lt;copy&gt; /etc/nginx/nginx.conf &amp;&amp; sudo nginx -t &amp;&amp; sudo systemctl reload nginx</code>. Deleted folders have no
        copy.
      </Note>

      <GuideHeading>Big files: scp and rsync</GuideHeading>
      <p>
        Uploads go up to the limit in <code>/etc/panel/config.toml</code> (<code>[files] upload_max_mb</code>) and always leave free space. For bigger or
        many files, copy over SSH from your computer:
      </p>
      <Command label="One file up:" text="scp ./backup.tar.gz you@server-ip:/var/www/site/" />
      <Command label="A folder, resumable, only what changed:" text="rsync -avP ./site/ you@server-ip:/var/www/site/" />
    </HelpGuide>
  );
}
