import { useEffect, useRef, useState } from "react";
import type { FitAddon, SearchAddon, Terminal } from "@/features/terminal/xterm-loader";
import { notifySessionExpired } from "@/lib/api/clients";
import { ApiRequestError } from "@/lib/api/request";
import { basePath } from "@/lib/base-path";
import { applyModifiers, NO_MODIFIERS, type Modifiers } from "../extra-keys";
import { attachTerminal, terminalStreamUrl } from "../terminal-api";
import { TerminalConnection, type ConnectionState, type StreamSocket } from "../terminal-connection";
import type { TerminalInfo } from "../terminal-contracts";
import { reviewPaste, type PasteReview } from "../terminal-paste";
import { pinchFontSize, TERMINAL_FONT_FAMILY, type TerminalPrefs } from "../terminal-prefs";
import { terminalTheme } from "../terminal-themes";
import { ExtraKeyRow } from "./extra-key-row";
import { PasteDialog } from "./paste-dialog";
import { TerminalSearchBar } from "./terminal-search-bar";
import { TerminalStoppedOverlay, type StopReason } from "./terminal-stopped-overlay";

/** One open terminal tab, as the page tracks it. */
export interface TerminalTab {
  id: string;
  resumeKey: string;
  /** The ticket POST /terminals gave; reattaching tabs fetch their own. */
  ticket?: string;
  root: boolean;
  recording: boolean;
  title: string;
  notice?: string;
}

interface TerminalViewProps {
  tab: TerminalTab;
  prefs: TerminalPrefs;
  isDark: boolean;
  /** Shown now; hidden tabs keep their shell and output but don't measure. */
  active: boolean;
  onTitle: (title: string) => void;
  onInfo: (info: TerminalInfo) => void;
  onState: (state: ConnectionState) => void;
  /** The shell has ended or can't be reached any more: drop the tab's key. */
  onFinished: () => void;
  onFontSize: (size: number) => void;
}

/** How long xterm waits for the web font before drawing with a fallback. */
const FONT_LOAD_TIMEOUT_MS = 3_000;

/** Fonts xterm measures before drawing, or its cells come out the wrong width. */
async function loadFont(prefs: TerminalPrefs): Promise<void> {
  if (prefs.font !== "meslo" || !("fonts" in document)) return;
  const fonts = Promise.all([
    document.fonts.load(`${prefs.fontSize}px "MesloLGS NF"`),
    document.fonts.load(`bold ${prefs.fontSize}px "MesloLGS NF"`),
  ]);
  await Promise.race([fonts, new Promise((resolve) => window.setTimeout(resolve, FONT_LOAD_TIMEOUT_MS))]).catch(() => undefined);
}

function isCoarsePointer(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
}

/**
 * xterm.js wired to one terminal's stream. Truecolor, mouse reports,
 * bracketed paste and the alternate screen are xterm's defaults and stay
 * on, so nano, vim and nvim work fully. Pastes go through a check first.
 */
export function TerminalView({ tab, prefs, isDark, active, onTitle, onInfo, onState, onFinished, onFontSize }: TerminalViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal>(undefined);
  const fit = useRef<FitAddon>(undefined);
  const search = useRef<SearchAddon>(undefined);
  const connection = useRef<TerminalConnection>(undefined);
  const modifiers = useRef<Modifiers>(NO_MODIFIERS);
  const callbacks = useRef({ onTitle, onInfo, onState, onFinished, onFontSize });
  const [stopped, setStopped] = useState<StopReason>();
  const [loadError, setLoadError] = useState<string>();
  const [paste, setPaste] = useState<{ text: string; review: PasteReview }>();
  const [searching, setSearching] = useState(false);
  const [mods, setMods] = useState<Modifiers>(NO_MODIFIERS);
  const [touch] = useState(isCoarsePointer);
  const initialPrefs = useRef(prefs);
  const initialDark = useRef(isDark);

  useEffect(() => {
    callbacks.current = { onTitle, onInfo, onState, onFinished, onFontSize };
  });

  const setModifiers = (next: Modifiers) => {
    modifiers.current = next;
    setMods(next);
  };

  /** Asks first when the text has several lines or a risky command. */
  const pasteText = (text: string) => {
    if (text === "") return;
    const review = reviewPaste(text, tab.root);
    if (review.needsConfirm) {
      setPaste({ text, review });
      return;
    }
    term.current?.paste(text);
    term.current?.focus();
  };
  const pasteRef = useRef(pasteText);
  useEffect(() => {
    pasteRef.current = pasteText;
  });

  // ─── xterm and the stream, once per terminal ───────────────
  useEffect(() => {
    let disposed = false;
    const cleanups: (() => void)[] = [];
    const start = async () => {
      const xterm = await import("@/features/terminal/xterm-loader");
      const startPrefs = initialPrefs.current;
      await loadFont(startPrefs);
      const element = host.current;
      if (disposed || !element) return;
      const terminal = new xterm.Terminal({
        fontFamily: TERMINAL_FONT_FAMILY[startPrefs.font],
        fontSize: startPrefs.fontSize,
        cursorStyle: startPrefs.cursorStyle,
        cursorBlink: startPrefs.cursorBlink,
        scrollback: startPrefs.scrollback,
        theme: terminalTheme(startPrefs.theme, initialDark.current),
        // Unicode 11 widths (emoji, CJK) need the proposed API.
        allowProposedApi: true,
        macOptionIsMeta: true,
        rightClickSelectsWord: false,
      });
      const fitAddon = new xterm.FitAddon();
      const searchAddon = new xterm.SearchAddon();
      terminal.loadAddon(fitAddon);
      terminal.loadAddon(searchAddon);
      terminal.loadAddon(new xterm.Unicode11Addon());
      terminal.unicode.activeVersion = "11";
      terminal.loadAddon(
        new xterm.WebLinksAddon((_event, uri) => {
          window.open(uri, "_blank", "noopener,noreferrer");
        }),
      );
      terminal.open(element);
      // WebGL draws much faster; a browser without it, or one that drops the
      // context (GPU reset, too many tabs), falls back to the DOM renderer.
      try {
        const webgl = new xterm.WebglAddon();
        webgl.onContextLoss(() => webgl.dispose());
        terminal.loadAddon(webgl);
      } catch {
        // The DOM renderer is already in place.
      }
      term.current = terminal;
      fit.current = fitAddon;
      search.current = searchAddon;
      cleanups.push(() => terminal.dispose());

      const conn = new TerminalConnection(
        {
          openSocket: (ticket) => new WebSocket(terminalStreamUrl(window.location, basePath(), tab.id, ticket)) as unknown as StreamSocket,
          reattach: () => attachTerminal(tab.id, tab.resumeKey),
          isGone: (error) => error instanceof ApiRequestError && (error.status === 404 || error.status === 403),
        },
        {
          onAttached: (info) => {
            // The replay that follows repaints the screen; without a reset
            // a reattach would show everything twice.
            terminal.reset();
            setStopped(undefined);
            callbacks.current.onInfo(info);
          },
          onOutput: (bytes) => terminal.write(bytes),
          onState: (state) => callbacks.current.onState(state),
          onStopped: (outcome) => {
            if (outcome === "session-ended") {
              notifySessionExpired();
              return;
            }
            setStopped(outcome);
            if (outcome !== "taken-over" && outcome !== "refused") callbacks.current.onFinished();
          },
        },
      );
      connection.current = conn;
      cleanups.push(() => conn.dispose());

      terminal.onData((data) => {
        const current = modifiers.current;
        if (current.ctrl || current.alt) setModifiers(NO_MODIFIERS);
        conn.sendText(applyModifiers(data, current));
      });
      terminal.onBinary((data) => conn.sendBinaryString(data));
      terminal.onResize(({ cols, rows }) => conn.resize(cols, rows));
      terminal.onTitleChange((title) => callbacks.current.onTitle(title));
      // Selecting copies, as in most Linux terminals.
      terminal.onSelectionChange(() => {
        const selected = terminal.getSelection();
        if (selected) navigator.clipboard?.writeText(selected).catch(() => undefined);
      });
      terminal.attachCustomKeyEventHandler((event) => {
        if (event.type !== "keydown" || !event.ctrlKey || !event.shiftKey) return true;
        if (event.code === "KeyC") {
          const selected = terminal.getSelection();
          if (selected) navigator.clipboard?.writeText(selected).catch(() => undefined);
          event.preventDefault();
          return false;
        }
        if (event.code === "KeyV") {
          // The browser's own paste event follows and is checked below.
          return false;
        }
        if (event.code === "KeyF") {
          event.preventDefault();
          setSearching(true);
          return false;
        }
        return true;
      });

      // Every paste (keys, the browser's menu, right-click) is checked first.
      // Capturing on the wrapper runs before xterm's own handler on its textarea.
      const onPaste = (event: ClipboardEvent) => {
        event.preventDefault();
        event.stopPropagation();
        pasteRef.current(event.clipboardData?.getData("text/plain") ?? "");
      };
      const onContextMenu = (event: MouseEvent) => {
        event.preventDefault();
        if (terminal.hasSelection()) {
          navigator.clipboard?.writeText(terminal.getSelection()).catch(() => undefined);
          terminal.clearSelection();
          return;
        }
        navigator.clipboard
          ?.readText()
          .then((text) => pasteRef.current(text))
          .catch(() => undefined);
      };
      element.addEventListener("paste", onPaste, true);
      element.addEventListener("contextmenu", onContextMenu);
      cleanups.push(() => {
        element.removeEventListener("paste", onPaste, true);
        element.removeEventListener("contextmenu", onContextMenu);
      });

      cleanups.push(addPinchZoom(element, () => terminal.options.fontSize ?? 14, (size) => callbacks.current.onFontSize(size)));

      const observer = new ResizeObserver(() => {
        if (element.offsetWidth > 0 && element.offsetHeight > 0) fitAddon.fit();
      });
      observer.observe(element);
      cleanups.push(() => observer.disconnect());
      fitAddon.fit();
      conn.resize(terminal.cols, terminal.rows);

      if (tab.ticket) {
        conn.start(tab.ticket);
      } else {
        try {
          conn.start(await attachTerminal(tab.id, tab.resumeKey));
        } catch (error: unknown) {
          if (disposed) return;
          const gone = error instanceof ApiRequestError && (error.status === 404 || error.status === 403);
          setStopped(gone ? "gone" : "refused");
          if (gone) callbacks.current.onFinished();
        }
      }
      terminal.focus();
    };
    start().catch((error: unknown) => {
      if (!disposed) setLoadError(error instanceof Error ? error.message : "The terminal couldn't load.");
    });
    return () => {
      disposed = true;
      for (const cleanup of cleanups.reverse()) cleanup();
      term.current = undefined;
      connection.current = undefined;
    };
    // One xterm and one stream per terminal; preferences apply below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.id]);

  // ─── Preferences, live ─────────────────────────────────────
  useEffect(() => {
    const terminal = term.current;
    if (!terminal) return;
    let cancelled = false;
    void loadFont(prefs).then(() => {
      if (cancelled) return;
      terminal.options.fontFamily = TERMINAL_FONT_FAMILY[prefs.font];
      terminal.options.fontSize = prefs.fontSize;
      terminal.options.cursorStyle = prefs.cursorStyle;
      terminal.options.cursorBlink = prefs.cursorBlink;
      terminal.options.scrollback = prefs.scrollback;
      terminal.options.theme = terminalTheme(prefs.theme, isDark);
      if (host.current && host.current.offsetWidth > 0) fit.current?.fit();
    });
    return () => {
      cancelled = true;
    };
  }, [prefs, isDark]);

  // A tab shown again measures again, and takes the keyboard.
  useEffect(() => {
    if (!active) return;
    const id = window.requestAnimationFrame(() => {
      if (host.current && host.current.offsetWidth > 0) fit.current?.fit();
      term.current?.focus();
    });
    return () => window.cancelAnimationFrame(id);
  }, [active]);

  const sendKey = (sequence: string) => {
    connection.current?.sendText(sequence);
    term.current?.focus();
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {searching ? (
        <TerminalSearchBar
          onFind={(query, backwards) => {
            if (backwards) search.current?.findPrevious(query);
            else search.current?.findNext(query);
          }}
          onClose={() => {
            search.current?.clearDecorations();
            setSearching(false);
            term.current?.focus();
          }}
        />
      ) : null}
      <div ref={host} className="min-h-0 flex-1 overflow-hidden p-1" style={{ backgroundColor: terminalTheme(prefs.theme, isDark).background }} />
      {touch ? (
        <ExtraKeyRow
          modifiers={mods}
          applicationCursor={() => term.current?.modes.applicationCursorKeysMode ?? false}
          onModifiers={setModifiers}
          onSend={sendKey}
        />
      ) : null}
      {loadError ? <TerminalStoppedOverlay reason="load-failed" detail={loadError} /> : null}
      {stopped ? <TerminalStoppedOverlay reason={stopped} onResume={stopped === "taken-over" || stopped === "refused" ? () => connection.current?.resume() : undefined} /> : null}
      <PasteDialog
        paste={paste}
        onCancel={() => {
          setPaste(undefined);
          term.current?.focus();
        }}
        onConfirm={() => {
          if (paste) term.current?.paste(paste.text);
          setPaste(undefined);
          term.current?.focus();
        }}
      />
    </div>
  );
}

/**
 * Two fingers change the font size, as in a phone's terminal apps.
 * Returns the cleanup.
 */
function addPinchZoom(element: HTMLElement, currentSize: () => number, onSize: (size: number) => void): () => void {
  let start: { distance: number; size: number } | undefined;
  const distance = (touches: TouchList) => {
    const a = touches[0];
    const b = touches[1];
    return a && b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0;
  };
  const onStart = (event: TouchEvent) => {
    if (event.touches.length === 2) start = { distance: distance(event.touches), size: currentSize() };
  };
  const onMove = (event: TouchEvent) => {
    if (!start || event.touches.length !== 2) return;
    event.preventDefault();
    const size = pinchFontSize(start.size, start.distance, distance(event.touches));
    if (size !== currentSize()) onSize(size);
  };
  const onEnd = (event: TouchEvent) => {
    if (event.touches.length < 2) start = undefined;
  };
  element.addEventListener("touchstart", onStart, { passive: true });
  element.addEventListener("touchmove", onMove, { passive: false });
  element.addEventListener("touchend", onEnd);
  return () => {
    element.removeEventListener("touchstart", onStart);
    element.removeEventListener("touchmove", onMove);
    element.removeEventListener("touchend", onEnd);
  };
}
