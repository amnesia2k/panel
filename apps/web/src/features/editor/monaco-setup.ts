// Monaco and everything it needs, in one module that only the editor
// imports dynamically: the dashboard and the file browser never download
// it (it is several MB), and phones get a plain textarea instead. It is
// bundled with the release rather than fetched from a CDN, so the editor
// works on a server with no internet access and under the panel's CSP.
import * as monaco from "monaco-editor";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker.js?worker";
import CssWorker from "monaco-editor/esm/vs/language/css/css.worker.js?worker";
import HtmlWorker from "monaco-editor/esm/vs/language/html/html.worker.js?worker";
import JsonWorker from "monaco-editor/esm/vs/language/json/json.worker.js?worker";
import TsWorker from "monaco-editor/esm/vs/language/typescript/ts.worker.js?worker";
import { configureMonacoYaml, type JSONSchema } from "monaco-yaml";
import { registerExtraLanguages } from "./extra-languages";
import composeSchema from "./schemas/compose.schema.json";
import workflowSchema from "./schemas/github-workflow.schema.json";
import packageSchema from "./schemas/package.schema.json";
import tsconfigSchema from "./schemas/tsconfig.schema.json";
import YamlWorker from "./yaml.worker.ts?worker";

self.MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    switch (label) {
      case "json":
        return new JsonWorker();
      case "css":
      case "scss":
      case "less":
        return new CssWorker();
      case "html":
        return new HtmlWorker();
      case "typescript":
      case "javascript":
        return new TsWorker();
      case "yaml":
        return new YamlWorker();
      default:
        return new EditorWorker();
    }
  },
};

registerExtraLanguages(monaco);

// The schemas' own ids are URLs; nothing is fetched (requests stay off).
monaco.json.jsonDefaults.setDiagnosticsOptions({
  validate: true,
  allowComments: false,
  enableSchemaRequest: false,
  schemas: [
    { uri: "https://json.schemastore.org/package.json", fileMatch: ["**/package.json"], schema: packageSchema },
    { uri: "https://json.schemastore.org/tsconfig.json", fileMatch: ["**/tsconfig.json", "**/tsconfig.*.json", "**/jsconfig.json"], schema: tsconfigSchema },
  ],
});

configureMonacoYaml(monaco, {
  enableSchemaRequest: false,
  schemas: [
    {
      uri: "https://raw.githubusercontent.com/compose-spec/compose-spec/main/schema/compose-spec.json",
      fileMatch: ["**/docker-compose.yml", "**/docker-compose.yaml", "**/docker-compose.*.yml", "**/docker-compose.*.yaml", "**/compose.yml", "**/compose.yaml"],
      schema: composeSchema as JSONSchema,
    },
    { uri: "https://json.schemastore.org/github-workflow.json", fileMatch: ["**/.github/workflows/*.yml", "**/.github/workflows/*.yaml"], schema: workflowSchema as unknown as JSONSchema },
  ],
});

/**
 * The project's node_modules aren't in the browser, so every import of a
 * package would be "Cannot find module". Those codes are ignored; the
 * checker still reports mistakes inside the files themselves. Real
 * project-wide errors are Layer 3 (the project's own tsserver).
 */
const IGNORED_DIAGNOSTICS = [2307, 2792, 7016, 2875, 2503];
for (const defaults of [monaco.typescript.typescriptDefaults, monaco.typescript.javascriptDefaults]) {
  defaults.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false, diagnosticCodesToIgnore: IGNORED_DIAGNOSTICS });
}

/** Applies a project's tsconfig compilerOptions (already mapped to Monaco's numbers). */
export function setCompilerOptions(options: Record<string, unknown>): void {
  const base = {
    allowNonTsExtensions: true,
    // TSX files open without a tsconfig too.
    jsx: monaco.typescript.JsxEmit.ReactJSX,
    target: monaco.typescript.ScriptTarget.ESNext,
    module: monaco.typescript.ModuleKind.ESNext,
    moduleResolution: monaco.typescript.ModuleResolutionKind.NodeJs,
    allowJs: true,
  };
  monaco.typescript.typescriptDefaults.setCompilerOptions({ ...base, ...options });
  monaco.typescript.javascriptDefaults.setCompilerOptions({ ...base, ...options });
}
setCompilerOptions({});

export function themeName(): string {
  return document.documentElement.classList.contains("dark") ? "vs-dark" : "vs";
}

export { monaco };
