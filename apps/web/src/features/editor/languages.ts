/**
 * Which Monaco language highlights a file, from its name. The TODO's list
 * (TS/JS, JSON, YAML, Dockerfile, Nginx, shell, Markdown, dotenv) comes
 * first; Monaco's other built-in languages follow by extension. Anything
 * unknown is plain text, never a guess that colours it wrongly.
 */
const BY_NAME: Record<string, string> = {
  dockerfile: "dockerfile",
  containerfile: "dockerfile",
  "nginx.conf": "nginx",
  makefile: "plaintext",
  ".bashrc": "shell",
  ".bash_profile": "shell",
  ".profile": "shell",
  ".zshrc": "shell",
  ".editorconfig": "ini",
  ".gitignore": "plaintext",
  ".npmrc": "ini",
  ".prettierrc": "json",
  ".eslintrc": "json",
  ".babelrc": "json",
  "tsconfig.json": "jsonc",
  "jsconfig.json": "jsonc",
};

const BY_EXTENSION: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "jsonc",
  json5: "jsonc",
  yml: "yaml",
  yaml: "yaml",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  md: "markdown",
  mdx: "markdown",
  css: "css",
  scss: "scss",
  less: "less",
  html: "html",
  htm: "html",
  xml: "xml",
  svg: "xml",
  py: "python",
  go: "go",
  rs: "rust",
  php: "php",
  rb: "ruby",
  java: "java",
  sql: "sql",
  toml: "ini",
  ini: "ini",
  conf: "plaintext",
  graphql: "graphql",
  gql: "graphql",
  dockerfile: "dockerfile",
};

/** Nginx's own folders: a site's file there has no extension. */
const NGINX_FOLDERS = ["nginx/sites-available/", "nginx/sites-enabled/", "nginx/conf.d/", "nginx/snippets/"];

export function languageFor(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (BY_NAME[name]) return BY_NAME[name];
  if (name === ".env" || name.startsWith(".env.") || name.endsWith(".env")) return "dotenv";
  if (name.startsWith("dockerfile.") || name.endsWith(".dockerfile")) return "dockerfile";
  if (name.startsWith("docker-compose") || name.startsWith("compose.")) return "yaml";
  if (NGINX_FOLDERS.some((folder) => path.includes(folder)) || name.endsWith(".nginx")) return "nginx";
  const dot = name.lastIndexOf(".");
  if (dot > 0 || (dot === 0 && name.indexOf(".", 1) > 0)) {
    const extension = name.slice(dot + 1);
    if (extension === "conf" && path.includes("nginx")) return "nginx";
    return BY_EXTENSION[extension] ?? "plaintext";
  }
  return "plaintext";
}
