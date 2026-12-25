import type { NoteSpan } from "../release-notes";
import { parseNotes } from "../release-notes";

/** Release notes with their headings, bullets, bold text and clickable links. */
export function ReleaseNotesView({ text }: { text: string }) {
  const blocks = parseNotes(text);
  return (
    <div className="mt-2 flex flex-col gap-1 rounded-md border border-border bg-surface p-3 break-words">
      {blocks.map((block, i) => {
        if (block.kind === "gap") return <div key={i} className="h-1.5" />;
        if (block.kind === "heading") {
          return (
            <p key={i} className="font-semibold">
              <Spans spans={block.spans} />
            </p>
          );
        }
        if (block.kind === "item") {
          return (
            <p key={i} className="flex gap-2 pl-1">
              <span aria-hidden className="text-muted-foreground">
                •
              </span>
              <span className="min-w-0">
                <Spans spans={block.spans} />
              </span>
            </p>
          );
        }
        return (
          <p key={i}>
            <Spans spans={block.spans} />
          </p>
        );
      })}
    </div>
  );
}

function Spans({ spans }: { spans: NoteSpan[] }) {
  return spans.map((span, i) => {
    if (span.kind === "link") {
      return (
        <a key={i} href={span.href} target="_blank" rel="noopener noreferrer" className="text-signal-strong underline underline-offset-2 hover:opacity-80">
          {span.text}
        </a>
      );
    }
    return span.kind === "bold" ? <strong key={i}>{span.text}</strong> : <span key={i}>{span.text}</span>;
  });
}
