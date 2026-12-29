import { Command, GuideHeading, HelpGuide, Note, Step, Steps, Warning } from "@/components/help/help-guide";

/** How setup works, and a path for a new server and for one already in use. */
export function SetupOverviewGuide() {
  return (
    <HelpGuide title="Need help? How server setup works, and where to start">
      <p>
        Each item below is a recipe: one task, such as making your admin user or installing Node.js. Nothing runs until you
        press Apply, and every recipe works the same way:
      </p>
      <Steps>
        <Step title="Open it and fill in the settings. Each recipe page has its own guide with the details." />
        <Step title="Press Preview changes. The panel checks the server and lists exactly what would change: packages, files (with the lines added and removed), services. Nothing is changed yet." />
        <Step title="Press Apply. The job page shows each step and its output live. You can leave the page; the job keeps going." />
        <Step title="If a step fails, the steps already done are undone automatically. A finished job can be undone later from its page." />
      </Steps>
      <GuideHeading>What the labels mean</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li><strong>Not set up</strong>: nothing from this recipe is on the server yet.</li>
        <li><strong>Partly done</strong>: some of it is already there (perhaps set up by hand); applying adds only the rest.</li>
        <li>
          <strong>Done</strong>: everything is in place, whether the panel did it or it was there already (the line under the
          step says what was found). For Node.js, PM2 and Docker without sudo, done means done for the accounts it names;
          open the step to set it up for another account too.
        </li>
        <li><strong>Needs your input</strong>: it can't tell what you want until you fill in its settings (a name, a password).</li>
        <li><strong>Blocked</strong>: something on the server must be dealt with first. The recipe says what, and why.</li>
      </ul>
      <GuideHeading>A brand-new server</GuideHeading>
      <p>
        Follow the order of the list, or the “Next step” link above it: the admin user, the firewall, then the software your
        apps need. A typical Node.js server takes about 15 minutes. Install the waiting updates too: the top bar links to
        Settings › Server updates whenever there are some.
      </p>
      <GuideHeading>Databases</GuideHeading>
      <p>
        Optional, so they don't count towards the progress above. Install only the engines your apps use; the ones already on
        the server are shown as installed. To create a database and an account for one app, use that engine's row in
        Databases.
      </p>
      <GuideHeading>A server already running apps</GuideHeading>
      <p>
        Recipes check before they change anything, leave what is already there alone, and stop instead of restarting things
        that are in use. Still:
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>Read the preview before every apply. If it would replace a file you edited by hand, the preview shows the lines that change.</li>
        <li>Apply at a quiet time: installing updates and Nginx reloads can make running services restart briefly.</li>
        <li>A <strong>Blocked</strong> recipe is the panel protecting something already in use. Read why before doing anything it suggests.</li>
      </ul>
      <Note>Everything the panel does is in the job list below, with who did it and when.</Note>
    </HelpGuide>
  );
}

/** How to read a plan before applying it. */
export function PreviewGuide() {
  return (
    <HelpGuide title="How to read this preview">
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>Each line is one change, in the order it will run. The icon shows its kind: package, file, service, user, firewall.</li>
        <li>
          File changes open to show the file. Lines in green are added, lines in red are removed. A file marked “replaces
          the current file” already exists: check you don't lose a setting you added by hand.
        </li>
        <li>“Already in place” lists what the recipe found done and will leave alone.</li>
        <li>Applying asks for your password again if you haven't typed it recently: these changes run as root.</li>
      </ul>
      <Note>
        If the server changes between the preview and the apply (another person, an update), the panel refuses and shows a
        fresh preview instead of applying something you didn't see.
      </Note>
    </HelpGuide>
  );
}

/** What to do with a job's result, above all a failed one. */
export function JobGuide() {
  return (
    <HelpGuide title="Need help? Reading this job, and what to do if it failed">
      <GuideHeading>Rolled back</GuideHeading>
      <p>
        A step failed, and the panel undid every step before it. The server is as it was. Read the last lines of the output
        for the reason, fix it, then apply the recipe again. Common reasons:
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Download or package errors</strong> (“Temporary failure resolving”, “404 Not Found”): the server couldn't
          reach a package mirror. Wait a few minutes and try again, or check the server's internet with{" "}
          <code>curl -I https://deb.debian.org</code>.
        </li>
        <li>
          <strong>“Could not get lock”</strong>: another package install was running for over 10 minutes (often the daily
          automatic update). Try again later.
        </li>
        <li>
          <strong>A configuration test failed</strong> (sshd -t, nginx -t): a setting was refused, so it was never loaded.
          The output names the file and line.
        </li>
      </ul>
      <GuideHeading>Failed</GuideHeading>
      <Warning>
        A step failed and undoing an earlier one failed too, so some changes may still be in place. The steps list shows
        which ones finished. Plan the same recipe again: its preview shows what is on the server now.
      </Warning>
      <GuideHeading>Interrupted</GuideHeading>
      <p>The panel restarted (an update or a server restart) in the middle. Plan the recipe again to see what is left to do.</p>
      <GuideHeading>Undo</GuideHeading>
      <p>
        Undo puts back what this job changed: files return to their earlier content, packages it installed are removed,
        settings return to their old values. Things that may hold your data, such as databases, are left in place.
      </p>
      <GuideHeading>Still stuck?</GuideHeading>
      <Command label="The panel's own checks, from an SSH session:" text="sudo panelctl doctor" />
      <Note>Copy the job's output (the Output panel) when asking someone for help: it has everything they need.</Note>
    </HelpGuide>
  );
}
