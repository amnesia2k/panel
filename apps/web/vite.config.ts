import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// The panel's URL path (e.g. /p-7f3a9c) is random per install, so production
// builds use relative asset URLs plus a <base href> that the API fills in when
// it serves index.html. In dev, the path matches dev/config.dev.toml.
const DEV_BASE = "/panel";
const BASE_PLACEHOLDER = "/__PANEL_BASE__/";
const DEV_PORT = 5173;
const DEV_API = "http://127.0.0.1:8443";
const MONACO_ESM = path.resolve(import.meta.dirname, "node_modules/monaco-editor/esm/vs").replaceAll("\\", "/");

function devBaseHref(): Plugin {
  return {
    name: "panel-dev-base-href",
    apply: "serve",
    transformIndexHtml: (html) => html.replace(BASE_PLACEHOLDER, `${DEV_BASE}/`),
  };
}

export default defineConfig(({ command }) => ({
  base: command === "serve" ? `${DEV_BASE}/` : "./",
  plugins: [tanstackRouter({ target: "react", autoCodeSplitting: true }), react(), tailwindcss(), devBaseHref()],
  resolve: {
    alias: [
      { find: "@", replacement: path.resolve(import.meta.dirname, "src") },
      // monaco-yaml's worker helper imports Monaco's editor worker by its
      // old deep path, which Monaco 0.58's exports map no longer allows, and
      // from a package bun installs apart from Monaco (a peer it can't see).
      // Point every such import at the one Monaco this app ships.
      { find: /^monaco-editor\/esm\/vs\/(.*)$/, replacement: `${MONACO_ESM}/$1` },
    ],
  },
  server: {
    port: DEV_PORT,
    proxy: { [`${DEV_BASE}/api`]: { target: DEV_API, ws: true } },
  },
  build: { outDir: "dist", emptyOutDir: true },
}));
