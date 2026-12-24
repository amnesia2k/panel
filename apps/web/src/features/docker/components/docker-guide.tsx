import { Command, GuideHeading, HelpGuide, Warning } from "@/components/help/help-guide";

/** The Docker page: what is shown and what the buttons do. */
export function DockerGuide() {
  return (
    <HelpGuide title="Need help? Docker on this server">
      <p>
        Every container on the server, grouped by Compose project, with live CPU and memory. Start, stop, restart, read a
        container&apos;s logs, and clear out what you no longer use.
      </p>
      <GuideHeading>What to know</GuideHeading>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>
          <strong>Stopped</strong> exited cleanly; <strong>Crashed</strong> exited with an error: its logs usually say why.
        </li>
        <li>
          A container started by Compose comes back the next time someone runs <code>docker compose up</code> in its folder, even
          after you remove it here.
        </li>
        <li>Removing a container keeps its volumes (your data). Removing an image is refused while a container uses it.</li>
        <li>CPU is a share of the whole server, like the dashboard&apos;s figure.</li>
      </ul>
      <Warning>
        Removing asks for your password again. A removed container can&apos;t be brought back from here; its image and volumes
        stay, so Compose can recreate it.
      </Warning>
      <GuideHeading>Clearing out old containers over SSH</GuideHeading>
      <p>Stopped containers of a project whose folder is gone, then images nothing uses:</p>
      <Command text="docker ps -a --filter label=com.docker.compose.project=NAME" />
      <Command text="docker rm $(docker ps -aq --filter label=com.docker.compose.project=NAME --filter status=exited)" />
      <Command text="docker image prune" />
    </HelpGuide>
  );
}
