import { describe, expect, it } from "vitest";
import { editorConfigFolders, globToRegExp, parseEditorConfig, settingsFor } from "./editorconfig";

describe("editorconfig", () => {
  const top = parseEditorConfig(`root = true
# comment
[*]
indent_style = space
indent_size = 2
end_of_line = lf
insert_final_newline = true

[*.{go,mk}]
indent_style = tab
tab_width = 4

[Makefile]
indent_style = tab
`);

  it("reads sections and root", () => {
    expect(top.root).toBe(true);
    expect(top.sections.map((s) => s.glob)).toEqual(["*", "*.{go,mk}", "Makefile"]);
  });

  it("applies matching sections in order", () => {
    expect(settingsFor("src/a.ts", [{ folder: "", config: top }])).toEqual({
      insertSpaces: true,
      tabSize: 2,
      endOfLine: "lf",
      insertFinalNewline: true,
    });
    expect(settingsFor("cmd/main.go", [{ folder: "", config: top }])).toMatchObject({ insertSpaces: false, tabSize: 4 });
    expect(settingsFor("Makefile", [{ folder: "", config: top }])).toMatchObject({ insertSpaces: false });
  });

  it("lets a nearer file win, and stops at root", () => {
    const inner = parseEditorConfig("[*.ts]\nindent_size = 4\n");
    expect(settingsFor("web/a.ts", [{ folder: "", config: top }, { folder: "web", config: inner }]).tabSize).toBe(4);
    expect(settingsFor("api/a.ts", [{ folder: "", config: top }, { folder: "web", config: inner }]).tabSize).toBe(2);
    const outer = parseEditorConfig("[*]\nend_of_line = crlf\n");
    expect(settingsFor("a.ts", [{ folder: "", config: outer }, { folder: "", config: top }]).endOfLine).toBe("lf");
  });

  it("turns globs into path patterns", () => {
    expect(globToRegExp("*.ts").test("a/b/c.ts")).toBe(true);
    expect(globToRegExp("src/*.ts").test("src/a.ts")).toBe(true);
    expect(globToRegExp("src/*.ts").test("src/x/a.ts")).toBe(false);
    expect(globToRegExp("src/**/*.ts").test("src/a.ts")).toBe(true);
    expect(globToRegExp("lib/**.js").test("lib/x/y.js")).toBe(true);
  });

  it("lists the folders to look in", () => {
    expect(editorConfigFolders("a/b/c.ts")).toEqual(["", "a", "a/b"]);
    expect(editorConfigFolders("c.ts")).toEqual([""]);
  });
});
