/**
 * Formats with Prettier in the browser, loaded only when someone formats.
 * The project's own .prettierrc is used when it is JSON or YAML; a
 * prettier.config.js would mean running the project's code, which the panel
 * never does, so it falls back to Prettier's defaults (and says so).
 */
const PARSERS: Record<string, string> = {
  typescript: "typescript",
  javascript: "babel",
  json: "json",
  jsonc: "json",
  css: "css",
  scss: "scss",
  less: "less",
  markdown: "markdown",
  yaml: "yaml",
  html: "html",
};

export function canFormat(language: string): boolean {
  return PARSERS[language] !== undefined;
}

export async function formatWithPrettier(text: string, language: string, path: string, options: Record<string, unknown>): Promise<string> {
  const parser = PARSERS[language];
  if (!parser) return text;
  const [prettier, babel, estree, typescript, postcss, markdown, yaml, html] = await Promise.all([
    import("prettier/standalone"),
    import("prettier/plugins/babel"),
    import("prettier/plugins/estree"),
    import("prettier/plugins/typescript"),
    import("prettier/plugins/postcss"),
    import("prettier/plugins/markdown"),
    import("prettier/plugins/yaml"),
    import("prettier/plugins/html"),
  ]);
  return prettier.format(text, {
    ...options,
    parser,
    filepath: path,
    plugins: [babel, estree, typescript, postcss, markdown, yaml, html],
  });
}

/** A .prettierrc's text as options: JSON first, then YAML (both are allowed). */
export async function parsePrettierConfig(text: string): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    // Not JSON: try YAML below.
  }
  const { parse } = await import("yaml");
  const parsed: unknown = parse(text);
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
}
