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
