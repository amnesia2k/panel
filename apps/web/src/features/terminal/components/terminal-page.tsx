import { Link, useNavigate } from "@tanstack/react-router";
import { Expand, Plus, Settings2, ShieldAlert, SquareTerminal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { InlineError } from "@/components/ui/inline-error";
import { LoadingState } from "@/components/ui/state-panels";
import { StatusBadge } from "@/components/ui/status-badge";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { API_ERROR_CODES } from "@/lib/api/error-codes";
import { ApiRequestError } from "@/lib/api/request";
import { cn } from "@/lib/cn";
import { forgetResumeKey, pruneResumeKeys, rememberResumeKey, resumeKeyFor } from "../resume-keys";
import { closeTerminal, openTerminal } from "../terminal-api";
import type { ConnectionState } from "../terminal-connection";
import type { OpenTerminalRequest, TerminalInfo, TerminalMode } from "../terminal-contracts";
import { useRefreshTerminals, useTerminals } from "../terminal-hooks";
import { readPrefs, writePrefs, type TerminalPrefs } from "../terminal-prefs";
import { TerminalPageGuide } from "./terminal-guide";
import { TerminalPrefsPanel } from "./terminal-prefs-panel";
import { TerminalView, type TerminalTab } from "./terminal-view";
import { TotpDialog } from "./totp-dialog";

/**
 * Size asked for before xterm has measured: the first resize after the
 * stream attaches corrects it.
 */
const INITIAL_COLS = 120;
const INITIAL_ROWS = 32;

interface TerminalPageProps {
  /** "Open terminal here": the folder to start in. */
  dir?: string;
  /** "root" opens a root shell (the Root shell button's link). */
  mode?: TerminalMode;
}

interface TabState extends TerminalTab {
  state: ConnectionState;
  finished: boolean;
}

/** The browser terminal: tabs of shells, each one the account's own login shell. */
export function TerminalPage({ dir, mode }: TerminalPageProps) {
  const overview = useTerminals();
  const refresh = useRefreshTerminals();
  const navigate = useNavigate();
  const isDark = useIsDark();
  const [prefs, setPrefsState] = useState<TerminalPrefs>(readPrefs);
  const [tabs, setTabs] = useState<TabState[]>([]);
  const [activeId, setActiveId] = useState<string>();
  const [showPrefs, setShowPrefs] = useState(false);
  const [error, setError] = useState<string>();
  const [opening, setOpening] = useState(false);
  const [pending, setPending] = useState<OpenTerminalRequest>();
  const [askPassword, setAskPassword] = useState(false);
  const [askCode, setAskCode] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [restored, setRestored] = useState(false);
  const autoOpened = useRef(false);
  const area = useRef<HTMLDivElement>(null);

  const status = overview.data?.status;
  const setPrefs = (next: TerminalPrefs) => {
    setPrefsState(next);
    writePrefs(next);
  };
  const updateTab = (id: string, change: Partial<TabState>) => setTabs((all) => all.map((t) => (t.id === id ? { ...t, ...change } : t)));

  // Tabs this browser opened come back after a reload; the server keeps
  // their shells for 15 minutes. Done while rendering, once, so the first
  // paint already has them (React's "adjust state on new data" pattern).
  if (overview.data && !restored) {
    setRestored(true);
    const live = overview.data.terminals;
    pruneResumeKeys(live.map((t) => t.id));
    const mine = live.flatMap((t) => {
      const resumeKey = resumeKeyFor(t.id);
      return resumeKey ? [tabFor(t, resumeKey)] : [];
    });
    if (mine.length > 0) {
      setTabs(mine);
      setActiveId(mine[0]?.id);
    }
  }

  const open = async (request: OpenTerminalRequest) => {
    setError(undefined);
    setOpening(true);
    try {
      const opened = await openTerminal(request);
      rememberResumeKey(opened.terminal.id, opened.resumeKey);
      setTabs((all) => [...all, { ...tabFor(opened.terminal, opened.resumeKey), ticket: opened.ticket, notice: opened.notice }]);
      setActiveId(opened.terminal.id);
      setNotice(opened.notice);
      setPending(undefined);
      void refresh();
    } catch (cause: unknown) {
      if (cause instanceof ApiRequestError && cause.code === API_ERROR_CODES.reauthRequired) {
        setPending(request);
        setAskPassword(true);
      } else if (cause instanceof ApiRequestError && cause.code === API_ERROR_CODES.totpRequired) {
        setPending(request);
        setAskCode(cause.message);
      } else {
        setPending(undefined);
        setError(cause instanceof Error ? cause.message : "The terminal couldn't be opened. Try again.");
      }
    } finally {
      setOpening(false);
    }
  };

  const openNew = (newMode: TerminalMode, folder?: string) => {
    const request: OpenTerminalRequest = { mode: newMode, cols: INITIAL_COLS, rows: INITIAL_ROWS };
    if (folder) request.dir = folder;
    else if (prefs.startIn === "home") request.home = true;
    void open(request);
  };

  // "Open terminal here" and the Root shell link open one terminal, once;
  // the address is cleaned so a reload doesn't open another.
  useEffect(() => {
    if (autoOpened.current || !status?.allowed || (dir === undefined && mode === undefined)) return;
    autoOpened.current = true;
    openNew(mode ?? "self", dir);
    void navigate({ to: "/terminal", search: {}, replace: true });
    // Runs once, when the status first says a terminal may be opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status?.allowed]);

  const close = async (tab: TabState) => {
    if (!tab.finished) {
      try {
        await closeTerminal(tab.id);
      } catch (cause: unknown) {
        // Already gone is what was wanted.
        if (!(cause instanceof ApiRequestError && cause.status === 404)) {
          setError(cause instanceof Error ? cause.message : "The terminal couldn't be closed.");
          return;
        }
      }
    }
    forgetResumeKey(tab.id);
    const left = tabs.filter((t) => t.id !== tab.id);
    setTabs(left);
    if (activeId === tab.id) setActiveId(left[left.length - 1]?.id);
    void refresh();
  };

  const fullScreen = async () => {
    const element = area.current;
    if (!element) return;
    try {
      await element.requestFullscreen();
      // Chromium's Keyboard Lock hands Ctrl+W/T/N to the page in full screen.
      await keyboardLock()?.lock(["KeyW", "KeyT", "KeyN"]);
    } catch {
      // Full screen refused or Keyboard Lock missing: the browser keeps those keys.
    }
  };
  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement) keyboardLock()?.unlock();
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const running = tabs.filter((t) => !t.finished).length;
  const atLimit = status !== undefined && running >= status.maxPerPerson;
  const elsewhere = (overview.data?.terminals ?? []).filter((t) => !tabs.some((tab) => tab.id === t.id));
  const active = tabs.find((t) => t.id === activeId);

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4">
      <PageHeader
        title="Terminal"
        description="Your own shell on this server, the same as ssh: your shell, prompt theme, aliases and editor."
        help={<TerminalPageGuide />}
        actions={
          status?.allowed ? (
            <>
              <Button size="sm" onClick={() => openNew("self")} isPending={opening} pendingLabel="Opening…" disabled={atLimit}>
                <Plus aria-hidden className="h-4 w-4" />
                New terminal
              </Button>
              {status.canRoot ? (
                <Button size="sm" variant="outline" onClick={() => openNew("root")} disabled={atLimit || opening}>
                  <ShieldAlert aria-hidden className="h-4 w-4 text-danger" />
                  Root shell
                </Button>
              ) : null}
              <Button size="sm" variant="outline" onClick={() => setShowPrefs((v) => !v)} aria-expanded={showPrefs}>
                <Settings2 aria-hidden className="h-4 w-4" />
                Look and feel
              </Button>
              <Button size="sm" variant="outline" onClick={() => void fullScreen()} disabled={tabs.length === 0}>
                <Expand aria-hidden className="h-4 w-4" />
                Full screen
              </Button>
            </>
          ) : undefined
        }
      />
      {overview.isPending ? <LoadingState /> : null}
      {overview.isError ? <InlineError>{overview.error.message}</InlineError> : null}
      {status && !status.allowed ? <NotAllowed reason={status.reason} enabled={status.enabled} /> : null}
      {showPrefs ? <TerminalPrefsPanel prefs={prefs} onChange={setPrefs} /> : null}
      {error ? <InlineError>{error}</InlineError> : null}
      {atLimit ? <p className="text-sm text-muted-foreground">You have {status?.maxPerPerson} terminals open, the most per person. Close one to open another.</p> : null}
      {status?.allowed && !prefs.keysNoteDismissed && tabs.length > 0 ? (
        <KeysNote onFullScreen={() => void fullScreen()} onDismiss={() => setPrefs({ ...prefs, keysNoteDismissed: true })} />
      ) : null}
      {notice ? (
        <p role="status" className="flex items-start justify-between gap-2 rounded-md bg-amber-soft px-3 py-2 text-sm">
          {notice}
          <button type="button" aria-label="Dismiss" onClick={() => setNotice(undefined)}>
            <X aria-hidden className="h-4 w-4" />
          </button>
        </p>
      ) : null}

      {tabs.length > 0 ? (
        <div ref={area} className="flex h-[calc(100dvh-14rem)] min-h-80 flex-col overflow-hidden rounded-lg border border-border bg-surface">
          <div role="tablist" aria-label="Terminals" className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border px-1">
            {tabs.map((tab) => (
              <div key={tab.id} className={cn("flex shrink-0 items-center border-b-2", tab.id === activeId ? "border-signal-strong" : "border-transparent")}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab.id === activeId}
                  onClick={() => setActiveId(tab.id)}
                  className={cn("flex max-w-56 items-center gap-1.5 px-2 py-2 text-sm", tab.id === activeId ? "text-foreground" : "text-muted-foreground")}
                >
                  {tab.root ? <ShieldAlert aria-label="Root" className="h-3.5 w-3.5 shrink-0 text-danger" /> : <SquareTerminal aria-hidden className="h-3.5 w-3.5 shrink-0" />}
                  <span className="truncate font-mono text-xs">{tab.title}</span>
                  {tab.state === "reconnecting" ? <span className="text-xs text-amber-strong">reconnecting…</span> : null}
                  {tab.finished ? <span className="text-xs">ended</span> : null}
                </button>
                <button type="button" aria-label={`Close ${tab.title}`} onClick={() => void close(tab)} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                  <X aria-hidden className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
          {active?.root ? (
            <p className="shrink-0 bg-danger px-3 py-1 text-xs font-medium text-background">
              Root shell: every command here has full control of this server.
            </p>
          ) : null}
          {active?.recording ? (
            <div className="flex shrink-0 justify-end px-2 py-1">
              <StatusBadge tone="danger">Recorded</StatusBadge>
            </div>
          ) : null}
          {tabs.map((tab) => (
            <div key={tab.id} role="tabpanel" hidden={tab.id !== activeId} className={cn("min-h-0 flex-1 flex-col", tab.id === activeId ? "flex" : "hidden")}>
              <TerminalView
                tab={tab}
                prefs={prefs}
                isDark={isDark}
                active={tab.id === activeId}
                onTitle={(title) => updateTab(tab.id, { title })}
                onInfo={(info) => updateTab(tab.id, { root: info.root, recording: info.recording, ticket: undefined })}
                onState={(state) => updateTab(tab.id, { state })}
                onFinished={() => {
                  forgetResumeKey(tab.id);
                  updateTab(tab.id, { finished: true });
                  void refresh();
                }}
                onFontSize={(fontSize) => setPrefs({ ...prefs, fontSize })}
              />
            </div>
          ))}
        </div>
      ) : status?.allowed && !opening ? (
        <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border p-6 text-sm">
          <p className="text-muted-foreground">No terminal open in this browser.</p>
          <Button onClick={() => openNew("self")}>Open a terminal</Button>
        </div>
      ) : null}

      {elsewhere.length > 0 ? (
        <section className="flex flex-col gap-2 text-sm">
          <h2 className="font-medium">Open in another browser</h2>
          <p className="text-muted-foreground">These shells were opened from another browser or device; only that browser can show them. Close them here if they were left behind.</p>
          <ul className="flex flex-col gap-1">
            {elsewhere.map((t) => (
              <li key={t.id} className="flex items-center gap-3">
                <span className="font-mono text-xs">
                  {t.account} in {t.dir}
                  {t.attached ? " (in use)" : " (detached)"}
                </span>
                <Button size="sm" variant="outline" onClick={() => void close({ ...tabFor(t, ""), finished: false })}>
                  Close
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <p className="text-sm text-muted-foreground">
        <Link to="/settings" search={{ tab: "terminal" }} className="text-signal-strong hover:underline">
          Change your shell, theme or editor
        </Link>{" "}
        in Settings › Terminal.
      </p>

      <ReauthDialog
        open={askPassword}
        action="open a shell on this server"
        onCancel={() => {
          setAskPassword(false);
          setPending(undefined);
        }}
        onConfirmed={() => {
          setAskPassword(false);
          if (pending) void open(pending);
        }}
      />
      <TotpDialog
        message={askCode}
        onCancel={() => {
          setAskCode(undefined);
          setPending(undefined);
        }}
        onSubmit={(code) => {
          setAskCode(undefined);
          if (pending) void open({ ...pending, totpCode: code });
        }}
      />
    </div>
  );
}

function tabFor(info: TerminalInfo, resumeKey: string): TabState {
  return {
    id: info.id,
    resumeKey,
    root: info.root,
    recording: info.recording,
    title: `${info.account}: ${info.dir}`,
    state: "connecting",
    finished: false,
  };
}

function NotAllowed({ reason, enabled }: { reason?: string; enabled: boolean }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-5 text-sm">
      <p className="font-medium">{enabled ? "The browser terminal isn't open to your account" : "The browser terminal is off"}</p>
      <p className="text-muted-foreground">
        {reason ?? (enabled ? "An admin can allow your account in Settings › Access." : "An admin can turn it on in Settings › Access.")}
      </p>
      <Link to="/settings" search={{ tab: "access" }} className="w-fit text-signal-strong hover:underline">
        Settings › Access
      </Link>
    </div>
  );
}

function KeysNote({ onFullScreen, onDismiss }: { onFullScreen: () => void; onDismiss: () => void }) {
  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-surface px-3 py-2 text-sm sm:flex-row sm:items-center">
      <p className="flex-1 text-muted-foreground">
        Ctrl+W, Ctrl+T and Ctrl+N belong to the browser in a normal tab. In full screen (Chrome, Edge) or with the panel installed as an app,
        they go to the terminal.
      </p>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={onFullScreen}>
          Full screen
        </Button>
        <Button size="sm" variant="ghost" onClick={onDismiss}>
          Got it
        </Button>
      </div>
    </div>
  );
}

/** Chromium's Keyboard Lock (not in TypeScript's DOM types yet). */
interface KeyboardLock {
  lock: (codes?: string[]) => Promise<void>;
  unlock: () => void;
}

function keyboardLock(): KeyboardLock | undefined {
  const keyboard = (navigator as Navigator & { keyboard?: Partial<KeyboardLock> }).keyboard;
  if (!keyboard || typeof keyboard.lock !== "function" || typeof keyboard.unlock !== "function") return undefined;
  return keyboard as KeyboardLock;
}

/** Follows the panel's light or dark (the class on <html> that the theme toggle sets). */
function useIsDark(): boolean {
  const [isDark, setIsDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const observer = new MutationObserver(() => setIsDark(document.documentElement.classList.contains("dark")));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  return isDark;
}
