import { Command, GuideHeading, HelpGuide, Note, Output, Step, Steps, Warning } from "@/components/help/help-guide";
import { type GuideContext, valueOr } from "./guide-context";

/** The deploy form: what each field does and how to check the commands first. */
export function AppGuide({ values }: GuideContext) {
  const name = valueOr(values, "name", "shop");
  const port = typeof values.port === "string" && values.port !== "" ? values.port : "3000";
  const compose = values.runtime === "compose";
  return (
    <HelpGuide title="Need help? What this form means, and what a deploy does">
      <p>
        Applying clones (or updates) <code>/var/www/{name}</code>, then runs your commands as the app's account, in this order:
        install, build, migration, start. The panel then checks the app answers on port {port}. If any step fails, everything
        before it is undone and the previous version keeps running.
      </p>
      <GuideHeading>Check the commands on your computer first</GuideHeading>
      <p>In a fresh copy of the repository, the same commands should work one after the other:</p>
      {compose ? (
        <Command text="docker compose up --build" />
      ) : (
        <>
          <Command text="npm ci && npm run build && PORT=3000 npm start" />
          <Output>{"> shop@1.0.0 start\n> node dist/main.js\nListening on port 3000"}</Output>
        </>
      )}
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li><strong>Node.js line</strong>: default uses the account's default from Server setup → Node.js. Pick a line if the app needs another; it is installed for the account if missing.</li>
        <li><strong>Migration command</strong>: runs only when the code changed. A rollback doesn't undo it.</li>
        <li><strong>Port</strong>: your app must listen on it ({compose ? "publish it in the compose file as 127.0.0.1:" + port + ":<container port>" : "PM2 apps get it as PORT"}).</li>
        <li><strong>Load .env</strong>: the app's .env (edited on its page) is exported to the build and the app.</li>
      </ul>
      <GuideHeading>Only a Dockerfile, no compose.yaml?</GuideHeading>
      <p>Add this compose.yaml next to the Dockerfile, push it, and pick compose. Change 3000 to the port the app listens on inside the container:</p>
      <Output>{`services:\n  app:\n    build: .\n    restart: unless-stopped\n    env_file: .env\n    ports:\n      - "127.0.0.1:${port}:3000"`}</Output>
      <Note>
        127.0.0.1 keeps the port private to this server; the site in front of it is how visitors reach it. Compose stops if the env_file
        is missing, and the app's page (where you write the .env) only exists after the first deploy: leave that line out for
        the first deploy, then add it back once the .env is saved.
      </Note>
      <GuideHeading>When it can't run yet</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li><strong>PM2 isn't set up for the account</strong>: Server setup → Node.js, then PM2, for the same account.</li>
        <li><strong>The account can't use Docker</strong>: Server setup → Docker access.</li>
        <li><strong>Changed files in the folder</strong>: someone edited files on the server. Log in and look before deploying over them:</li>
      </ul>
      <Command text={`cd /var/www/${name} && git status`} />
      <Note>The first deploy takes a few minutes (install and build); later ones are faster.</Note>
      <Warning>
        A deploy restarts the app, so visitors may see errors for a few seconds. On a busy production app, deploy at a quiet time.
      </Warning>
    </HelpGuide>
  );
}

/** Deleting an app: what is kept, what goes. */
export function AppRemoveGuide({ values }: GuideContext) {
  const name = valueOr(values, "name", "shop");
  return (
    <HelpGuide title="Need help? What deleting an app does">
      <p>
        The app is stopped (its PM2 process or Compose containers) and removed from the panel. Its folder{" "}
        <code>/var/www/{name}</code>, its .env, its database and any site pointing to it are kept, unless you tick "Delete its files
        too".
      </p>
      <Steps>
        <Step title="Delete its site first (Sites), or the domain will show an error page once the app stops." />
        <Step title="Want a copy of the .env before deleting the files? On the server:">
          <Command text={`sudo cp /var/www/${name}/.env ~/${name}.env.bak`} />
        </Step>
        <Step title="Preview, then apply." />
      </Steps>
      <Warning>
        Deleting the files can't be undone, .env included. Databases are separate and are never deleted here. Just want it off for a
        while? Use Stop on the app's page instead.
      </Warning>
    </HelpGuide>
  );
}
