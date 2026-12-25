import { describe, expect, it } from "vitest";
import type { Tool } from "./tools-contracts";
import { byteLength, canInstall, canRemove, hasUpdate, homePath, newConfigPath, shortVersion, toolStateLabel } from "./tools-format";

const tool = (over: Partial<Tool>): Tool => ({
  id: "git",
  name: "Git",
  package: "git",
  command: "git",
  purpose: "",
  about: "",
  examples: [],
  installed: true,
  source: "apt",
  version: "1:2.43.0-1ubuntu7",
  candidate: "1:2.43.0-1ubuntu7",
  path: "/usr/bin/git",
  settings: "git-config",
  release: "",
  config: true,
  ...over,
});

describe("tools format", () => {
  it("shortens Debian versions to the upstream part", () => {
    expect(shortVersion("1:2.43.0-1ubuntu7")).toBe("2.43.0");
    expect(shortVersion("3.3.0-4")).toBe("3.3.0");
    expect(shortVersion("1.7.1")).toBe("1.7.1");
  });

  it("sees an update only for apt packages with a different candidate", () => {
    expect(hasUpdate(tool({}))).toBe(false);
    expect(hasUpdate(tool({ candidate: "1:2.43.0-1ubuntu7.1" }))).toBe(true);
    expect(hasUpdate(tool({ source: "manual", version: "", candidate: "1:2.43.0-1ubuntu7.1" }))).toBe(false);
    expect(toolStateLabel(tool({ candidate: "" }))).toBe("Installed");
  });

  it("removes only what apt owns, and installs only what is missing", () => {
    expect(canRemove(tool({}))).toBe(true);
    expect(canRemove(tool({ source: "manual" }))).toBe(false);
    expect(canRemove(tool({ source: "snap" }))).toBe(false);
    expect(canInstall(tool({}))).toBe(false);
    expect(canInstall(tool({ installed: false, source: "none" }))).toBe(true);
  });
});

describe("newConfigPath", () => {
  const exts = [".lua", ".vim"];
  it("puts a new file inside the tool's folder", () => {
    expect(newConfigPath(".config/nvim", "lua/plugins/telescope.lua", exts)).toEqual({ path: ".config/nvim/lua/plugins/telescope.lua" });
    expect(newConfigPath(".config/nvim", " /after.vim ", exts)).toEqual({ path: ".config/nvim/after.vim" });
  });
  it("refuses names the helper would refuse", () => {
    for (const bad of ["", "../x.lua", "lua//x.lua", "-x.lua", "a b.lua", "x.sh", "lua/./x.lua"]) {
      expect(newConfigPath(".config/nvim", bad, exts).error).toBeDefined();
    }
  });
});

describe("byteLength and homePath", () => {
  it("counts bytes, not characters", () => {
    expect(byteLength("é")).toBe(2);
    expect(homePath(".vimrc")).toBe("~/.vimrc");
  });
});
