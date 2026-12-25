/**
 * Settings › Your account and your terminal: each item is a recipe (planned,
 * previewed, undoable) or a page elsewhere that already does the job.
 */
export interface TerminalItem {
  title: string;
  description: string;
  /** The recipe opened at /settings/terminal/<id>. */
  recipe?: string;
  /** Or a page of its own. */
  to?: "/tools/$toolId";
  toolId?: string;
}

export const TERMINAL_ITEMS: readonly TerminalItem[] = [
  { title: "Default shell", description: "bash or zsh for your account.", recipe: "user-shell" },
  { title: "Default editor", description: "nano, vim or neovim for git, crontab -e and sudoedit.", recipe: "default-editor" },
  { title: "Zsh setup", description: "Oh My Zsh with a theme such as Powerlevel10k or Pure, and plugins.", recipe: "zsh-setup" },
  { title: "Prompt, aliases and PATH", description: "Your prompt, shortcuts, variables and extra folders on PATH.", recipe: "terminal-profile" },
  { title: "Neovim setup", description: "The official release and a starter config (kickstart.nvim or LazyVim).", to: "/tools/$toolId", toolId: "neovim" },
  { title: "tmux", description: "A starter ~/.tmux.conf with the mouse and a long scrollback.", to: "/tools/$toolId", toolId: "tmux" },
  { title: "Dotfiles from Git", description: "Bring your own .bashrc, .vimrc and others from a repository.", recipe: "dotfiles" },
  { title: "Login message", description: "What SSH shows at login: hide Ubuntu's parts, show this server's health.", recipe: "login-message" },
  { title: "Change a username", description: "Rename an account with its home folder, group and crontab.", recipe: "user-rename" },
];

/** Recipes that apply to the whole server, not one account: no account is filled in. */
export const SERVER_WIDE_RECIPES: readonly string[] = ["login-message"];

/** Where a terminal recipe's form starts: its last values for this account, with the account set. */
export function terminalStart(
  recipeId: string,
  user: string | undefined,
  last: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (SERVER_WIDE_RECIPES.includes(recipeId)) return last;
  if (!user) return last;
  // The last values were someone else's (an admin set up another account): start clean.
  if (last && last.user !== user) return { user };
  // Renaming: the new name is never carried over.
  if (recipeId === "user-rename") return { user };
  return { ...last, user };
}
