/**
 * The editor's tabs: which files are open, which one shows, and what each
 * holds compared with what is on the server. Kept apart from Monaco so the
 * rules (never drop unsaved work silently, keep a sensible tab after a
 * close) are tested on their own.
 */
export interface OpenFile {
  path: string;
  /** The text as last read from or saved to the server. */
  saved: string;
  /** The text in the editor now. */
  draft: string;
  /** The server's version the draft is based on (files.read's sha256). */
  base: string;
}

export interface Tabs {
  files: OpenFile[];
  active?: string;
}

export type TabAction =
  | { type: "open"; file: OpenFile }
  | { type: "focus"; path: string }
  | { type: "edit"; path: string; draft: string }
  | { type: "saved"; path: string; content: string; base: string }
  | { type: "close"; path: string }
  | { type: "renamed"; from: string; to: string }
  | { type: "removed"; path: string };

export const isDirty = (file: OpenFile) => file.draft !== file.saved;

function closeAt(state: Tabs, keep: (f: OpenFile) => boolean): Tabs {
  const index = state.files.findIndex((f) => f.path === state.active);
  const files = state.files.filter(keep);
  if (files.some((f) => f.path === state.active)) return { files, active: state.active };
  // The tab that took the closed one's place, or the one before it.
  const next = files[Math.min(Math.max(index, 0), files.length - 1)];
  return { files, active: next?.path };
}

export function tabsReducer(state: Tabs, action: TabAction): Tabs {
  switch (action.type) {
    case "open":
      if (state.files.some((f) => f.path === action.file.path)) return { ...state, active: action.file.path };
      return { files: [...state.files, action.file], active: action.file.path };
    case "focus":
      return state.files.some((f) => f.path === action.path) ? { ...state, active: action.path } : state;
    case "edit":
      return { ...state, files: state.files.map((f) => (f.path === action.path ? { ...f, draft: action.draft } : f)) };
    case "saved":
      return {
        ...state,
        files: state.files.map((f) => (f.path === action.path ? { ...f, saved: action.content, base: action.base } : f)),
      };
    case "close":
      return closeAt(state, (f) => f.path !== action.path);
    case "renamed": {
      const move = (p: string) => (p === action.from ? action.to : p.startsWith(`${action.from}/`) ? action.to + p.slice(action.from.length) : p);
      return { files: state.files.map((f) => ({ ...f, path: move(f.path) })), active: state.active && move(state.active) };
    }
    case "removed":
      return closeAt(state, (f) => f.path !== action.path && !f.path.startsWith(`${action.path}/`));
  }
}
