import { describe, expect, it } from "vitest";
import { diffLines, splitLines } from "./line-diff";

describe("splitLines", () => {
  it("drops only the empty line after a final newline", () => {
    expect(splitLines("")).toEqual([]);
    expect(splitLines("a\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("a\n\n")).toEqual(["a", ""]);
  });
});

describe("diffLines", () => {
  it("marks a new file as all added", () => {
    expect(diffLines("", "a\nb\n")).toEqual([
      { kind: "added", text: "a" },
      { kind: "added", text: "b" },
    ]);
  });

  it("keeps common lines and marks what changed", () => {
    const before = 'APT::Periodic::Update-Package-Lists "1";\nUnattended-Upgrade::Automatic-Reboot "false";\n';
    const after = 'APT::Periodic::Update-Package-Lists "1";\nUnattended-Upgrade::Automatic-Reboot "true";\n';
    expect(diffLines(before, after)).toEqual([
      { kind: "same", text: 'APT::Periodic::Update-Package-Lists "1";' },
      { kind: "removed", text: 'Unattended-Upgrade::Automatic-Reboot "false";' },
      { kind: "added", text: 'Unattended-Upgrade::Automatic-Reboot "true";' },
    ]);
  });

  it("shows identical files as unchanged", () => {
    expect(diffLines("x\ny\n", "x\ny\n").every((line) => line.kind === "same")).toBe(true);
  });
});
