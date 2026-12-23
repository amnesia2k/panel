import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import type { Inspection } from "../apps-contracts";

/** What the panel found in the repository, and why each field was filled as it was. */
export function InspectionNotes({ inspection }: { inspection: Inspection }) {
  return (
    <Panel>
      <PanelHeader title="What the panel found" />
      <PanelBody className="flex flex-col gap-3 text-sm">
        {inspection.warnings.map((warning) => (
          <p key={warning} role="alert" className="rounded-md bg-amber-soft px-3 py-2">
            {warning}
          </p>
        ))}
        {inspection.notes.length > 0 ? (
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {inspection.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">Nothing recognised: fill in the commands yourself.</p>
        )}
        {inspection.envExample ? (
          <p>
            The repository has a <code>.env.example</code>. After the first deploy, fill in the app's .env on its page (the
            editor starts from the example), then deploy again.
          </p>
        ) : null}
      </PanelBody>
    </Panel>
  );
}
