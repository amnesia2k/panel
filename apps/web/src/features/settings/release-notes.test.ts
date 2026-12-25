import { describe, expect, it } from "vitest";
import { parseInline, parseNotes } from "./release-notes";

const notes = `## What's Changed
* feat(web): custom dropdown everywhere by @amnesia2k in https://github.com/amnesia2k/panel/pull/10


**Full Changelog**: https://github.com/amnesia2k/panel/compare/v0.5.1...v0.5.2`;

describe("parseNotes", () => {
  it("reads GitHub's release notes", () => {
    const blocks = parseNotes(notes);
    expect(blocks.map((b) => b.kind)).toEqual(["heading", "item", "gap", "text"]);
    expect(blocks[1]?.spans.at(-1)).toEqual({ kind: "link", text: "https://github.com/amnesia2k/panel/pull/10", href: "https://github.com/amnesia2k/panel/pull/10" });
    expect(blocks[3]?.spans[0]).toEqual({ kind: "bold", text: "Full Changelog" });
    expect(blocks[3]?.spans.at(-1)).toMatchObject({ kind: "link", href: "https://github.com/amnesia2k/panel/compare/v0.5.1...v0.5.2" });
  });
});

describe("parseInline", () => {
  it("links Markdown links and leaves trailing punctuation out", () => {
    expect(parseInline("See [the docs](https://example.com/a).")).toEqual([
      { kind: "text", text: "See " },
      { kind: "link", text: "the docs", href: "https://example.com/a" },
      { kind: "text", text: "." },
    ]);
    expect(parseInline("at https://example.com/x, then")[1]).toEqual({ kind: "link", text: "https://example.com/x", href: "https://example.com/x" });
  });

  it("never links anything but https", () => {
    expect(parseInline("[x](javascript:alert(1)) http://plain.example")).toEqual([{ kind: "text", text: "[x](javascript:alert(1)) http://plain.example" }]);
  });
});
