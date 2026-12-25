/**
 * Reads JSON with comments and trailing commas, as tsconfig.json and
 * VS Code's own files allow. Strings are copied untouched, so a "//" inside
 * a URL stays. Throws on anything JSON.parse rejects after that.
 */
export function parseJsonc(text: string): unknown {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '"') {
      const start = i;
      i++;
      while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
      i++;
      out += text.slice(start, i);
    } else if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (ch === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
    } else {
      out += ch;
      i++;
    }
  }
  // A comma right before a closing bracket, with only spaces between.
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}
