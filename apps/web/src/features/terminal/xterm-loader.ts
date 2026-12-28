/**
 * Everything xterm.js needs, in one module the terminal view imports
 * dynamically: the dashboard and every other page never download it
 * (about 400 KB with its add-ons), only the terminal route does.
 */
import "@xterm/xterm/css/xterm.css";
import "./fonts/terminal-fonts.css";

export { Terminal } from "@xterm/xterm";
export { FitAddon } from "@xterm/addon-fit";
export { SearchAddon } from "@xterm/addon-search";
export { Unicode11Addon } from "@xterm/addon-unicode11";
export { WebLinksAddon } from "@xterm/addon-web-links";
export { WebglAddon } from "@xterm/addon-webgl";
