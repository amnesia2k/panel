import { describe, expect, it } from "vitest";
import type { Job } from "@/features/setup/setup-contracts";
import { appInputs, deploysOf, isAppFieldHidden, isSshRepo, newAppInputs, webhookUrl } from "./app-form";
import type { AppSettings } from "./apps-contracts";

const SETTINGS: AppSettings = {
  name: "shop",
  user: "deploy",
  repo: "git@github.com:you/shop.git",
  branch: "main",
  runtime: "pm2",
  nodeVersion: "",
  install: "npm ci",
  build: "npm run build",
  start: "npm start",
  port: 3000,
  loadEnv: true,
};

function job(id: string, recipeId: string, name: string): Job {
  return { id, recipeId, title: "App", user: "alice", inputs: { name }, state: "succeeded", steps: [], startedAt: "2026-12-23T10:00:00Z" };
}

describe("appInputs", () => {
  it("never sends a token back, so the stored one is kept", () => {
    expect(appInputs(SETTINGS).token).toBe("");
  });

  it("maps empty commands and the default Node.js to the recipe's values", () => {
    const inputs = appInputs(SETTINGS);
    expect(inputs.node_version).toBe("default");
    expect(inputs.migrate_command).toBe("");
    expect(inputs.start_command).toBe("npm start");
  });
});

describe("newAppInputs", () => {
  it("fills the form from what the repository holds", () => {
    const inputs = newAppInputs(
      { name: "shop", user: "deploy", repo: SETTINGS.repo, branch: "main" },
      { runtime: "compose", nodeVersion: "", envExample: false, notes: [], warnings: [] },
      "",
    );
    expect(inputs).toMatchObject({ runtime: "compose", port: 3000, install_command: "", load_env: true });
  });
});

describe("isAppFieldHidden", () => {
  it("shows the token only for HTTPS repositories", () => {
    expect(isAppFieldHidden("token", { repo: "git@github.com:a/b.git" })).toBe(true);
    expect(isAppFieldHidden("token", { repo: "https://github.com/a/b.git" })).toBe(false);
  });

  it("hides the PM2 fields for Compose", () => {
    expect(isAppFieldHidden("start_command", { runtime: "compose" })).toBe(true);
    expect(isAppFieldHidden("start_command", { runtime: "pm2" })).toBe(false);
    expect(isAppFieldHidden("port", { runtime: "compose" })).toBe(false);
  });
});

describe("deploysOf", () => {
  it("keeps this app's deploys and removal only", () => {
    const jobs = [job("1", "app", "shop"), job("2", "app", "blog"), job("3", "site", "shop"), job("4", "app-remove", "shop")];
    expect(deploysOf(jobs, "shop").map((j) => j.id)).toEqual(["1", "4"]);
  });
});

describe("webhookUrl and isSshRepo", () => {
  it("puts the webhook under the panel's base path", () => {
    expect(webhookUrl("https://panel.example.com", "/p-7f3a", "shop")).toBe("https://panel.example.com/p-7f3a/api/v1/hooks/apps/shop");
  });

  it("treats anything but https:// as SSH", () => {
    expect(isSshRepo("git@github.com:a/b.git")).toBe(true);
    expect(isSshRepo("ssh://git@host:2222/a/b.git")).toBe(true);
    expect(isSshRepo("https://github.com/a/b.git")).toBe(false);
  });
});
