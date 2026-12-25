import type * as Monaco from "monaco-editor";

/**
 * Highlighting for the two languages in the TODO's list Monaco doesn't ship:
 * Nginx config and .env files. Monarch tokenizers, colours only (no checks).
 */
export function registerExtraLanguages(monaco: typeof Monaco): void {
  monaco.languages.register({ id: "nginx", extensions: [".nginx"], aliases: ["Nginx"] });
  monaco.languages.setMonarchTokensProvider("nginx", {
    keywords: [
      "server", "location", "listen", "server_name", "root", "index", "return", "rewrite", "include", "upstream", "proxy_pass",
      "proxy_set_header", "try_files", "ssl_certificate", "ssl_certificate_key", "add_header", "if", "set", "error_page",
      "access_log", "error_log", "client_max_body_size", "gzip", "http", "events", "worker_processes", "map", "limit_req", "alias",
    ],
    tokenizer: {
      root: [
        [/#.*$/, "comment"],
        [/"([^"\\]|\\.)*"/, "string"],
        [/'([^'\\]|\\.)*'/, "string"],
        [/\$[\w]+/, "variable"],
        [/[{};]/, "delimiter"],
        [/\b\d+[kmgs]?\b/i, "number"],
        [/[a-z_][\w]*/, { cases: { "@keywords": "keyword", "@default": "identifier" } }],
      ],
    },
  });
  monaco.languages.setLanguageConfiguration("nginx", {
    comments: { lineComment: "#" },
    brackets: [["{", "}"]],
    autoClosingPairs: [{ open: "{", close: "}" }, { open: '"', close: '"' }, { open: "'", close: "'" }],
  });

  monaco.languages.register({ id: "dotenv", aliases: ["dotenv", ".env"] });
  monaco.languages.setMonarchTokensProvider("dotenv", {
    tokenizer: {
      root: [
        [/^\s*#.*$/, "comment"],
        [/^\s*(export\s+)?[A-Za-z_][\w.]*(?=\s*=)/, "variable"],
        [/=/, "delimiter", "@value"],
      ],
      value: [
        [/"([^"\\]|\\.)*"/, "string"],
        [/'[^']*'/, "string"],
        [/\s+#.*$/, "comment", "@pop"],
        [/\$\{?\w+\}?/, "variable"],
        [/[^\s#$]+/, "string"],
        [/$/, "", "@pop"],
      ],
    },
  });
  monaco.languages.setLanguageConfiguration("dotenv", { comments: { lineComment: "#" } });
}
