/**
 * GitHub's release notes are Markdown. The panel shows a small, safe part
 * of it: headings, bullets, **bold**, [text](https://...) and bare https
 * links. Everything becomes React text and <a> elements, never HTML, so a
 * release body can't inject markup.
 */
export type NoteSpan = { kind: "text" | "bold"; text: string } | { kind: "link"; text: string; href: string };

export interface NoteBlock {
  kind: "heading" | "item" | "text" | "gap";
  spans: NoteSpan[];
}

/** [text](https://...), **bold**, or a bare https URL (stopping before closing punctuation). */
const INLINE = /\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|\*\*([^*]+)\*\*|(https:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

export function parseInline(line: string): NoteSpan[] {
  const spans: NoteSpan[] = [];
  let last = 0;
  for (const m of line.matchAll(INLINE)) {
    const at = m.index ?? 0;
    if (at > last) spans.push({ kind: "text", text: line.slice(last, at) });
    if (m[1] !== undefined && m[2] !== undefined) spans.push({ kind: "link", text: m[1], href: m[2] });
    else if (m[3] !== undefined) spans.push(...parseInline(m[3]).map((s) => (s.kind === "text" ? { ...s, kind: "bold" as const } : s)));
    else if (m[4] !== undefined) spans.push({ kind: "link", text: m[4], href: m[4] });
    last = at + m[0].length;
  }
  if (last < line.length) spans.push({ kind: "text", text: line.slice(last) });
  return spans;
}

export function parseNotes(text: string): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.trim();
    if (!line) {
      if (blocks.length && blocks.at(-1)?.kind !== "gap") blocks.push({ kind: "gap", spans: [] });
      continue;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const item = /^[*-]\s+(.*)$/.exec(line);
    if (heading?.[1] !== undefined) blocks.push({ kind: "heading", spans: parseInline(heading[1]) });
    else if (item?.[1] !== undefined) blocks.push({ kind: "item", spans: parseInline(item[1]) });
    else blocks.push({ kind: "text", spans: parseInline(line) });
  }
  while (blocks.at(-1)?.kind === "gap") blocks.pop();
  return blocks;
}
