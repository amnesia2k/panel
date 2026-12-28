import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { jsonProblem } from "../nosql-format";
import { SqlEditor } from "./sql-editor";

/**
 * A whole document typed as Extended JSON, checked as JSON before it can
 * go on. The API parses it again (types such as {"$date": ...} and
 * {"$oid": ...} included) and shows the exact call before anything runs.
 */
export function DocumentEditorDialog({
  title,
  initial,
  description,
  label = "Document (Extended JSON)",
  onNext,
  onCancel,
}: {
  title: string;
  initial: string;
  description: string;
  /** The editor's name: MongoDB's documents are Extended JSON, others plain JSON. */
  label?: string;
  onNext: (json: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initial);
  const problem = jsonProblem(text, "object", false);
  const next = () => {
    if (!problem) onNext(text);
  };
  return (
    <Dialog
      open
      size="lg"
      onClose={onCancel}
      title={title}
      description={description}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={problem !== undefined} onClick={next}>
            Review the change
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <SqlEditor value={text} onChange={setText} onRun={next} names={[]} language="json" label={label} />
        {problem ? <p className="text-xs text-danger">{problem}</p> : null}
      </div>
    </Dialog>
  );
}
