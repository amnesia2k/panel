import type { OpenFile } from "../open-files";

/**
 * The phone editor: a plain textarea with the same tabs and save rules as
 * Monaco. No highlighting, but it scrolls, selects and pastes the way a
 * phone expects.
 */
export function PlainEditor({ file, onChange }: { file?: OpenFile; onChange: (path: string, draft: string) => void }) {
  if (!file) return <p className="grid h-full place-items-center p-4 text-sm text-muted-foreground">Open a file from the folder tree.</p>;
  return (
    <textarea
      aria-label={`Contents of ${file.path}`}
      value={file.draft}
      onChange={(event) => onChange(file.path, event.target.value)}
      spellCheck={false}
      autoCapitalize="none"
      autoCorrect="off"
      wrap="off"
      className="h-full w-full resize-none bg-surface p-3 font-mono text-xs leading-relaxed outline-none"
    />
  );
}
