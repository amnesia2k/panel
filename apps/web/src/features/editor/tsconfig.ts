import { parseJsonc } from "./jsonc";

/**
 * A project's tsconfig.json, read through the helper as text (it never runs
 * the project's code) and turned into options for Monaco's TypeScript
 * checker. `extends` is followed while it stays inside the app's folder:
 * a relative path, or a package in node_modules.
 */
export type ReadText = (path: string) => Promise<string | undefined>;

type Json = Record<string, unknown>;

/** How deep `extends` is followed: real projects use two or three. */
const MAX_EXTENDS = 8;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Joins and cleans a folder-relative path; undefined when it leaves the folder. */
export function joinInside(base: string, rel: string): string | undefined {
  const parts = base === "" ? [] : base.split("/");
  for (const part of rel.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return undefined;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/");
}

function folderOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

/** Where an `extends` value points, as candidate paths to try in order. */
export function extendsCandidates(from: string, value: string): string[] {
  const folder = folderOf(from);
  const withJson = (p: string) => (p.endsWith(".json") ? [p] : [`${p}.json`, `${p}/tsconfig.json`, p]);
  if (value.startsWith(".")) {
    const target = joinInside(folder, value);
    return target === undefined ? [] : withJson(target);
  }
  if (value.startsWith("/")) return [];
  // A package: node_modules beside the config, then in each folder above it.
  const out: string[] = [];
  let dir: string | undefined = folder;
  while (dir !== undefined) {
    const base = dir === "" ? `node_modules/${value}` : `${dir}/node_modules/${value}`;
    out.push(...withJson(base));
    dir = dir === "" ? undefined : folderOf(dir);
  }
  return out;
}

/** compilerOptions from tsconfig.json and everything it extends (nearer wins). */
export async function loadCompilerOptions(path: string, read: ReadText, depth = 0): Promise<Json> {
  const text = await read(path);
  if (text === undefined) return {};
  const config = parseJsonc(text);
  if (!isObject(config)) return {};
  let inherited: Json = {};
  const parents = typeof config.extends === "string" ? [config.extends] : Array.isArray(config.extends) ? config.extends : [];
  if (depth < MAX_EXTENDS) {
    for (const parent of parents) {
      if (typeof parent !== "string") continue;
      for (const candidate of extendsCandidates(path, parent)) {
        if ((await read(candidate)) === undefined) continue;
        inherited = { ...inherited, ...(await loadCompilerOptions(candidate, read, depth + 1)) };
        break;
      }
    }
  }
  return { ...inherited, ...(isObject(config.compilerOptions) ? config.compilerOptions : {}) };
}

// TypeScript's enum values, by the lower-case names tsconfig uses. Kept here
// rather than read from Monaco so this file loads without Monaco.
const TARGETS: Record<string, number> = {
  es3: 0, es5: 1, es6: 2, es2015: 2, es2016: 3, es2017: 4, es2018: 5, es2019: 6, es2020: 7, es2021: 8, es2022: 9, es2023: 10,
  es2024: 11, esnext: 99,
};
const MODULES: Record<string, number> = {
  none: 0, commonjs: 1, amd: 2, umd: 3, system: 4, es6: 5, es2015: 5, es2020: 6, es2022: 7, esnext: 99, node16: 100, node18: 101,
  nodenext: 199, preserve: 200,
};
const JSX: Record<string, number> = { preserve: 1, react: 2, "react-native": 3, "react-jsx": 4, "react-jsxdev": 5 };
const RESOLUTION: Record<string, number> = { classic: 1, node: 2, node10: 2, node16: 3, nodenext: 99, bundler: 100 };

/** Options that are flags in tsconfig and in Monaco alike. */
const FLAGS = [
  "strict", "noImplicitAny", "strictNullChecks", "strictFunctionTypes", "strictBindCallApply", "strictPropertyInitialization",
  "noImplicitThis", "useUnknownInCatchVariables", "alwaysStrict", "noUnusedLocals", "noUnusedParameters", "exactOptionalPropertyTypes",
  "noImplicitReturns", "noFallthroughCasesInSwitch", "noUncheckedIndexedAccess", "noImplicitOverride", "allowJs", "checkJs",
  "esModuleInterop", "allowSyntheticDefaultImports", "experimentalDecorators", "emitDecoratorMetadata", "resolveJsonModule",
  "isolatedModules", "verbatimModuleSyntax", "allowImportingTsExtensions", "useDefineForClassFields", "skipLibCheck",
];

/** Monaco's CompilerOptions from a tsconfig's: enums as numbers, known flags only. */
export function toMonacoOptions(options: Json): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const pick = (key: string, table: Record<string, number>) => {
    const value = options[key];
    if (typeof value === "string" && table[value.toLowerCase()] !== undefined) out[key] = table[value.toLowerCase()];
  };
  pick("target", TARGETS);
  pick("module", MODULES);
  pick("jsx", JSX);
  pick("moduleResolution", RESOLUTION);
  for (const flag of FLAGS) if (typeof options[flag] === "boolean") out[flag] = options[flag];
  if (typeof options.jsxImportSource === "string") out.jsxImportSource = options.jsxImportSource;
  if (Array.isArray(options.lib)) out.lib = options.lib.filter((l): l is string => typeof l === "string").map((l) => l.toLowerCase());
  return out;
}
