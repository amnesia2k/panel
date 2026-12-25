import { describe, expect, it } from "vitest";
import {
  completionKind,
  completionRange,
  fileUri,
  hoverParts,
  insertTextOf,
  locationsOf,
  pathInFolder,
  serversFor,
  toLspPosition,
  toMarker,
  type CompletionKinds,
} from "./lsp-convert";

const range = { start: { line: 0, character: 4 }, end: { line: 2, character: 1 } };
const severities = { Error: 8, Warning: 4, Info: 2, Hint: 1 };

describe("lsp-convert", () => {
  it("turns zero-based LSP positions into Monaco's one-based ones and back", () => {
    expect(toMarker({ range, message: "x" }, severities, "ts")).toMatchObject({
      startLineNumber: 1,
      startColumn: 5,
      endLineNumber: 3,
      endColumn: 2,
    });
    expect(toLspPosition({ lineNumber: 1, column: 5 })).toEqual({ line: 0, character: 4 });
  });

  it("maps severities and codes for markers", () => {
    expect(toMarker({ range, message: "a", severity: 2, code: { value: "no-var" } }, severities, "eslint")).toMatchObject({
      severity: 4,
      code: "no-var",
      source: "eslint",
    });
    expect(toMarker({ range, message: "a", severity: 4, code: 2304, source: "ts" }, severities, "x")).toMatchObject({
      severity: 1,
      code: "2304",
      source: "ts",
    });
  });

  it("maps completion kinds and falls back to text", () => {
    const kinds = Object.fromEntries(
      ["Text", "Method", "Function", "Constructor", "Field", "Variable", "Class", "Interface", "Module", "Property", "Unit", "Value", "Enum", "Keyword", "Snippet", "Color", "File", "Reference", "Folder", "EnumMember", "Constant", "Struct", "Event", "Operator", "TypeParameter"].map((name, i) => [name, i + 100]),
    ) as CompletionKinds;
    expect(completionKind(3, kinds)).toBe(kinds.Function);
    expect(completionKind(undefined, kinds)).toBe(kinds.Text);
    expect(completionKind(99, kinds)).toBe(kinds.Text);
  });

  it("uses a completion's text edit when it has one", () => {
    const word = { startLineNumber: 9, startColumn: 1, endLineNumber: 9, endColumn: 3 };
    const item = { label: "foo", textEdit: { range, newText: "foo()" } };
    expect(completionRange(item, word).startLineNumber).toBe(1);
    expect(insertTextOf(item)).toBe("foo()");
    expect(completionRange({ label: "bar" }, word)).toBe(word);
    expect(insertTextOf({ label: { label: "bar" } })).toBe("bar");
  });

  it("formats hover parts and drops empty ones", () => {
    expect(hoverParts([{ language: "ts", value: "const a: number" }, "", "doc"])).toEqual([
      { value: "```ts\nconst a: number\n```" },
      { value: "doc" },
    ]);
    expect(hoverParts({ kind: "markdown", value: "**b**" })).toEqual([{ value: "**b**" }]);
  });

  it("reads Location and LocationLink answers", () => {
    expect(locationsOf(null)).toEqual([]);
    expect(locationsOf({ uri: "file:///a", range })).toHaveLength(1);
    expect(locationsOf([{ targetUri: "file:///b", targetSelectionRange: range }])[0]?.uri).toBe("file:///b");
  });

  it("keeps files inside the folder and nothing else", () => {
    expect(fileUri("/srv/my app", "src/a b.ts")).toBe("file:///srv/my%20app/src/a%20b.ts");
    expect(pathInFolder("file:///srv/my%20app/src/a%20b.ts", "/srv/my app")).toBe("src/a b.ts");
    expect(pathInFolder("file:///srv/my%20appx/a.ts", "/srv/my app")).toBeUndefined();
    expect(pathInFolder("file:///srv/app/../etc/passwd", "/srv/app")).toBeUndefined();
    expect(pathInFolder("https://example.com/srv/app/a.ts", "/srv/app")).toBeUndefined();
  });

  it("picks servers by file type", () => {
    expect(serversFor("src/a.tsx")).toEqual(["typescript", "eslint"]);
    expect(serversFor("App.vue")).toEqual(["eslint"]);
    expect(serversFor("README.md")).toEqual([]);
  });
});
