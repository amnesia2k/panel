/** Which kind of computer a guide's commands are for. */
export type Platform = "windows" | "unix";

/** "Open a terminal" in the words of each system. */
export function openTerminal(platform: Platform): string {
  return platform === "windows"
    ? "Open PowerShell on your computer: press the Windows key, type PowerShell, and press Enter."
    : "Open Terminal on your computer (macOS: Cmd+Space, type Terminal, Enter. Linux: Ctrl+Alt+T on most desktops).";
}
