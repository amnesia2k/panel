import { describe, expect, it } from "vitest";
import { languageFor } from "./languages";

describe("languageFor", () => {
  it.each([
    ["src/main.ts", "typescript"],
    ["src/App.tsx", "typescript"],
    ["index.mjs", "javascript"],
    ["package.json", "json"],
    ["tsconfig.json", "jsonc"],
    [".github/workflows/ci.yml", "yaml"],
    ["docker-compose.yml", "yaml"],
    ["Dockerfile", "dockerfile"],
    ["Dockerfile.prod", "dockerfile"],
    ["deploy/nginx.conf", "nginx"],
    ["etc/nginx/sites-available/shop", "nginx"],
    ["scripts/deploy.sh", "shell"],
    ["README.md", "markdown"],
    [".env", "dotenv"],
    [".env.production", "dotenv"],
    [".editorconfig", "ini"],
    ["LICENSE", "plaintext"],
    ["data.unknownext", "plaintext"],
  ])("%s is %s", (path, language) => {
    expect(languageFor(path)).toBe(language);
  });
});
