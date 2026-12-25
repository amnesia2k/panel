import { describe, expect, it } from "vitest";
import { terminalStart } from "./terminal-settings";

describe("terminal settings form start", () => {
  it("fills in the logged-in account and keeps its last values", () => {
    expect(terminalStart("terminal-profile", "alice", { user: "alice", aliases: "ll=ls -l" })).toEqual({ user: "alice", aliases: "ll=ls -l" });
    expect(terminalStart("user-shell", "alice", undefined)).toEqual({ user: "alice" });
  });

  it("drops another account's values, and never repeats a rename", () => {
    expect(terminalStart("terminal-profile", "alice", { user: "bob", aliases: "x=y" })).toEqual({ user: "alice" });
    expect(terminalStart("user-rename", "alice", { user: "alice", name: "ada" })).toEqual({ user: "alice" });
  });

  it("leaves server-wide recipes as last applied", () => {
    expect(terminalStart("login-message", "alice", { health: true })).toEqual({ health: true });
  });
});
