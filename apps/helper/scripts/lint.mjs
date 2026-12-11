// go vet plus a gofmt check that fails when any file needs formatting.
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const dir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
execFileSync("go", ["vet", "./..."], { cwd: dir, stdio: "inherit" });
const unformatted = execFileSync("gofmt", ["-l", "."], { cwd: dir, encoding: "utf8" }).trim();
if (unformatted) {
  console.error(`gofmt needed:\n${unformatted}`);
  process.exit(1);
}
