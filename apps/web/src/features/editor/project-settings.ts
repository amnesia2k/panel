import { readFile } from "@/features/files/files-api";
import { parseEditorConfig, type EditorConfigFile } from "./editorconfig";
import { formatWithPrettier as format, parsePrettierConfig } from "./prettier-format";
import { loadCompilerOptions, toMonacoOptions } from "./tsconfig";

/**
 * Reads a project's own settings files through the helper, as text: the
 * panel never runs the project's code to learn them. A file that is
 * missing, binary, too big or refused reads as undefined.
 */
export async function readText(dir: string, path: string): Promise<string | undefined> {
  try {
    const file = await readFile(dir, path);
    return file.folder || file.binary || file.truncated ? undefined : file.content;
  } catch {
    return undefined;
  }
}

/** The folder's tsconfig.json compilerOptions, ready for Monaco. */
export async function projectCompilerOptions(dir: string): Promise<Record<string, unknown>> {
  try {
    return toMonacoOptions(await loadCompilerOptions("tsconfig.json", (p) => readText(dir, p)));
  } catch {
    // A tsconfig that doesn't parse: Monaco's defaults rather than nothing.
    return {};
  }
}

export async function editorConfigAt(dir: string, folder: string): Promise<EditorConfigFile | null> {
  const text = await readText(dir, folder === "" ? ".editorconfig" : `${folder}/.editorconfig`);
  return text === undefined ? null : parseEditorConfig(text);
}

/** Prettier's options from the folder: .prettierrc (JSON or YAML), or package.json's "prettier". */
export interface PrettierSetup {
  options: Record<string, unknown>;
  /** Where they came from, or why Prettier's defaults are used. */
  source: string;
}

const RC_FILES = [".prettierrc", ".prettierrc.json", ".prettierrc.yaml", ".prettierrc.yml"];
const CODE_CONFIGS = ["prettier.config.js", "prettier.config.mjs", "prettier.config.cjs", ".prettierrc.js", ".prettierrc.mjs", ".prettierrc.cjs", "prettier.config.ts"];

export async function prettierSetup(dir: string, rootNames: string[]): Promise<PrettierSetup> {
  for (const name of RC_FILES) {
    if (!rootNames.includes(name)) continue;
    const text = await readText(dir, name);
    if (text === undefined) continue;
    try {
      return { options: await parsePrettierConfig(text), source: name };
    } catch {
      return { options: {}, source: `${name} doesn't parse, so Prettier's defaults are used` };
    }
  }
  if (rootNames.includes("package.json")) {
    const text = await readText(dir, "package.json");
    try {
      const pkg: unknown = text === undefined ? undefined : JSON.parse(text);
      const options = typeof pkg === "object" && pkg !== null ? (pkg as Record<string, unknown>).prettier : undefined;
      if (typeof options === "object" && options !== null) return { options: options as Record<string, unknown>, source: 'package.json "prettier"' };
    } catch {
      // Not JSON: no options from it.
    }
  }
  const code = CODE_CONFIGS.find((name) => rootNames.includes(name));
  if (code) return { options: {}, source: `${code} is code, which the panel never runs, so Prettier's defaults are used` };
  return { options: {}, source: "Prettier's defaults (no .prettierrc in the folder)" };
}

export { format as formatWithPrettier };
