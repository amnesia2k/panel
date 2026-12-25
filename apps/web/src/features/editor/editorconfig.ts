/**
 * Just enough of EditorConfig (https://editorconfig.org) for the editor's
 * indent and line endings: sections with globs, the keys below, and
 * `root = true`. Files are applied from the folder down, nearer ones last.
 */
export interface EditorSettings {
  insertSpaces?: boolean;
  tabSize?: number;
  endOfLine?: "lf" | "crlf";
  trimTrailingWhitespace?: boolean;
  insertFinalNewline?: boolean;
}

interface Section {
  glob: string;
  props: Record<string, string>;
}

export interface EditorConfigFile {
  root: boolean;
  sections: Section[];
}

export function parseEditorConfig(text: string): EditorConfigFile {
  const file: EditorConfigFile = { root: false, sections: [] };
  let current: Section | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
    const section = /^\[(.*)\]$/.exec(line);
    if (section) {
      current = { glob: section[1] ?? "", props: {} };
      file.sections.push(current);
      continue;
    }
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim().toLowerCase();
    const value = line.slice(eq + 1).trim().toLowerCase();
    if (current) current.props[key] = value;
    else if (key === "root") file.root = value === "true";
  }
  return file;
}

/** Turns an EditorConfig glob into a regular expression for a path. */
export function globToRegExp(glob: string): RegExp {
  // No slash: the pattern matches a name in any folder, as the spec says.
  const anchored = glob.includes("/") ? glob.replace(/^\//, "") : `**/${glob}`;
  let re = "";
  for (let i = 0; i < anchored.length; i++) {
    const ch = anchored.charAt(i);
    if (ch === "*" && anchored[i + 1] === "*") {
      // "**/" also matches no folder at all.
      if (anchored[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i++;
      }
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else if (ch === "{") {
      const end = anchored.indexOf("}", i);
      if (end < 0) {
        re += "\\{";
        continue;
      }
      const options = anchored.slice(i + 1, end).split(",").map((o) => o.replace(/[.+^$()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*"));
      re += `(?:${options.join("|")})`;
      i = end;
    } else re += ch.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/**
 * The settings for `path` (relative to the folder) from the .editorconfig
 * files found, outermost first, each with the folder it sits in ("" for
 * the app's folder itself).
 */
/** No real project indents further; a typo shouldn't make 400-column tabs. */
const MAX_INDENT = 16;

export function settingsFor(path: string, files: { folder: string; config: EditorConfigFile }[]): EditorSettings {
  const props: Record<string, string> = {};
  // Start after the nearest root = true, as the spec says.
  let start = 0;
  files.forEach((f, i) => {
    if (f.config.root) start = i;
  });
  for (const { folder, config } of files.slice(start)) {
    const prefix = folder === "" ? "" : `${folder}/`;
    if (!path.startsWith(prefix)) continue;
    const rel = path.slice(prefix.length);
    for (const section of config.sections) {
      if (globToRegExp(section.glob).test(rel)) Object.assign(props, section.props);
    }
  }
  const out: EditorSettings = {};
  if (props.indent_style === "space") out.insertSpaces = true;
  if (props.indent_style === "tab") out.insertSpaces = false;
  // With tabs, a tab shows tab_width columns; with spaces, an indent is
  // indent_size of them (tab_width only when indent_size says "tab").
  const tabs = props.indent_style === "tab" || props.indent_size === "tab";
  const size = Number(tabs && props.tab_width ? props.tab_width : props.indent_size);
  if (Number.isInteger(size) && size > 0 && size <= MAX_INDENT) out.tabSize = size;
  if (props.end_of_line === "lf" || props.end_of_line === "crlf") out.endOfLine = props.end_of_line;
  if (props.trim_trailing_whitespace) out.trimTrailingWhitespace = props.trim_trailing_whitespace === "true";
  if (props.insert_final_newline) out.insertFinalNewline = props.insert_final_newline === "true";
  return out;
}

/** The folders whose .editorconfig may apply to path, outermost first. */
export function editorConfigFolders(path: string): string[] {
  const parts = path.split("/").slice(0, -1);
  const folders = [""];
  for (let i = 1; i <= parts.length; i++) folders.push(parts.slice(0, i).join("/"));
  return folders;
}
