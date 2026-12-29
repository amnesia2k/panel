import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Archive,
  Copy,
  Download,
  Eye,
  EyeOff,
  FilePlus,
  FolderInput,
  FolderPlus,
  HardDrive,
  KeyRound,
  Menu,
  PackageOpen,
  Pencil,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Upload,
  UserCog,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { ReauthDialog } from "@/features/auth/components/reauth-dialog";
import { useSession } from "@/features/auth/auth-hooks";
import { useWithPassword } from "@/features/auth/use-with-password";
import { formatBytes } from "@/features/files/format";
import { getCsrfToken } from "@/lib/api/csrf";
import { cn } from "@/lib/cn";
import { downloadUrl, explorerApi, rootOffOnLeave, type Mode } from "../explorer-api";
import type { Entry } from "../explorer-contracts";
import { sortEntries, type SortKey } from "../explorer-format";
import { explorerKeys, useAccounts, useJob, useListing, usePins, useRootStatus } from "../explorer-hooks";
import { ExplorerGuide } from "../guides/explorer-guide";
import { baseName, crumbs, joinPath, parentOf } from "../paths";
import { terminal } from "../terminal";
import { itemsFromDrop, itemsFromInput } from "../upload";
import type { ChangeContext } from "../change-context";
import { ChmodDialog, ChownDialog, CompressDialog, DeleteDialog, ExtractDialog, MoveDialog, NewDialog } from "./change-dialogs";
import { DeniedNote } from "./denied-note";
import { FileList } from "./file-list";
import { FilePreview } from "./file-preview";
import { InfoPanel } from "./info-panel";
import { JobRow } from "./job-row";
import { RootBar } from "./root-bar";
import { SideList } from "./side-list";
import { TerminalHint } from "./terminal-hint";
import { UploadList } from "./uploads";
import { useUploads } from "../use-uploads";
import { AddressBar } from "./address-bar";
import { BulkChmodDialog, BulkChownDialog, BulkDeleteDialog, BulkMoveDialog } from "./bulk-dialogs";

/** The listing's sort orders, as "key:direction". */
const SORT_OPTIONS = [
  { value: "name:asc", label: "Name" },
  { value: "size:desc", label: "Size, biggest first" },
  { value: "modified:desc", label: "Modified, newest first" },
  { value: "owner:asc", label: "Owner" },
];

/** Remembered in this browser, like ls -a in a shell alias. */
const DOTFILES_KEY = "panel.explorer.dotfiles";
const ARCHIVE = /\.(tar\.gz|tgz|tar|zip)$/i;

type Open =
  | { kind: "new-dir" | "new-file" }
  | { kind: "move" | "copy" | "delete" | "chmod" | "chown" | "extract" | "preview"; entry: Entry }
  | { kind: "compress"; names: string[] }
  | { kind: "bulk-move" | "bulk-delete" | "bulk-chmod" | "bulk-chown"; entries: Entry[] };

function readDotfiles(): boolean {
  try {
    return localStorage.getItem(DOTFILES_KEY) === "1";
  } catch {
    return false;
  }
}

function isDirEntry(e: Entry): boolean {
  return e.kind === "dir" || (e.kind === "link" && e.targetDir);
}

/** The whole server, the way cd and ls see it (PLAN.md 5.11). */
export function ExplorerPage({ path, countSizes: countOnOpen = false }: { path: string; countSizes?: boolean }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const session = useSession();
  const isAdmin = session.data?.role === "admin";
  const root = useRootStatus();
  const mode: Mode = root.data?.on ? "root" : "self";
  const accounts = useAccounts();
  const listing = useListing(path, mode);
  const pins = usePins();
  const [dotfiles, setDotfiles] = useState(readDotfiles);
  const [filter, setFilter] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: "name", desc: false });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [focused, setFocused] = useState<string>();
  const [open, setOpen] = useState<Open>();
  const [jobs, setJobs] = useState<string[]>([]);
  const [sizesJob, setSizesJob] = useState<string>();
  const [error, setError] = useState<string>();
  const [showPlaces, setShowPlaces] = useState(false);
  const [dragging, setDragging] = useState(false);
  const address = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const password = useWithPassword(setError);
  const addJob = (id: string) => setJobs((all) => [id, ...all.filter((j) => j !== id)]);
  const uploads = useUploads(path, mode, addJob);

  const me = accounts.data?.me;
  const home = me?.home || "/";
  const homes = useMemo(() => new Map((accounts.data?.users ?? []).map((u) => [u.name, u.home])), [accounts.data]);
  const first = listing.data?.pages[0];
  const account = mode === "root" ? "root" : (first?.as ?? me?.name ?? "you");

  // A new folder starts with nothing chosen.
  const [listed, setListed] = useState(path);
  if (listed !== path) {
    setListed(path);
    setSelected(new Set());
    setFocused(undefined);
    setFilter("");
    // The sizes are the last folder's: shown here they'd be put under this one's name.
    setSizesJob(undefined);
    // On a phone the places drawer covers the list: a place chosen, it closes.
    setShowPlaces(false);
  }

  // View as root never outlives the tab (the helper's 15 minutes is the backstop).
  const rootOn = root.data?.on === true && !root.data.always;
  useEffect(() => {
    if (!rootOn) return;
    const leave = () => rootOffOnLeave(getCsrfToken());
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [rootOn]);

  const entries = useMemo(() => {
    const all = listing.data?.pages.flatMap((p) => p.entries) ?? [];
    const q = filter.trim().toLowerCase();
    const shown = all.filter((e) => (dotfiles || !e.name.startsWith(".")) && (q === "" || e.name.toLowerCase().includes(q)));
    return sortEntries(shown, sort.key, sort.desc);
  }, [listing.data, dotfiles, filter, sort]);

  const go = (to: string) => void navigate({ to: "/files", search: { path: to } });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: explorerKeys.all });
  const pathOf = (e: Entry) => joinPath(path, e.name);
  const focusedEntry = entries.find((e) => e.name === focused);
  const chosen = entries.filter((e) => selected.has(e.name));
  const single = chosen.length === 1 ? chosen[0] : undefined;

  const openEntry = (e: Entry) => {
    if (e.locked) return;
    if (isDirEntry(e)) go(pathOf(e));
    else if (e.kind === "file" || e.kind === "link") setOpen({ kind: "preview", entry: e });
  };

  const switchRoot = (on: boolean) =>
    password.run(async () => {
      setError(undefined);
      const status = await (on ? explorerApi.rootOn() : explorerApi.rootOff());
      // The new mode first, then everything marked stale without refetching
      // the queries still on screen: those are the old mode's, and asking
      // for them as root after switching off only earns a 403. The new
      // mode's queries fetch as the page re-renders with it.
      queryClient.setQueryData(explorerKeys.root(), status);
      await queryClient.invalidateQueries({ queryKey: explorerKeys.all, refetchType: "none" });
    });

  const download = (e: Entry, format: "file" | "tar.gz" | "zip") => startDownload(pathOf(e), format);
  // Several chosen entries come down as one archive of the folder's chosen names.
  const downloadMany = (names: string[], format: "tar.gz" | "zip") => startDownload(path, format, names);
  const startDownload = (target: string, format: "file" | "tar.gz" | "zip", names?: string[]) =>
    password.run(async () => {
      setError(undefined);
      const started = await explorerApi.downloadStart(target, mode, format, names);
      // A plain navigation: the browser streams it to disk.
      window.location.assign(downloadUrl(started.downloadId));
    });

  const countSizes = () =>
    password.run(async () => {
      const job = await explorerApi.sizes(path, mode);
      setSizesJob(job.jobId);
    });

  // Opened from the dashboard's disk card: count once, as if Folder sizes was clicked.
  const counted = useRef<string>(undefined);
  useEffect(() => {
    if (!countOnOpen || counted.current === path) return;
    counted.current = path;
    void countSizes();
    // countSizes changes every render; this runs once per folder opened this way.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [countOnOpen, path]);

  const pin = async (p: string, pinned: boolean) => {
    try {
      queryClient.setQueryData(explorerKeys.pins(), await (pinned ? explorerApi.unpin(p) : explorerApi.pin(p)));
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Couldn't change the pin.");
    }
  };

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const index = entries.findIndex((e) => e.name === focused);
    const move = (to: number) => {
      const e = entries[Math.max(0, Math.min(entries.length - 1, to))];
      if (!e) return;
      setFocused(e.name);
      setSelected(new Set([e.name]));
    };
    if (event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowUp" && !event.altKey) move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(entries.length - 1);
    else if (event.key === "Enter" && focusedEntry) openEntry(focusedEntry);
    else if (event.key === "Backspace" || (event.key === "ArrowUp" && event.altKey)) go(parentOf(path));
    else if (event.key === "Delete" && isAdmin && single) setOpen({ kind: "delete", entry: single });
    else if (event.key === "Delete" && isAdmin && chosen.length > 1) setOpen({ kind: "bulk-delete", entries: chosen });
    else if (event.key === "F2" && isAdmin && single) setOpen({ kind: "move", entry: single });
    else if (event.key === "a" && (event.ctrlKey || event.metaKey)) setSelected(new Set(entries.map((e) => e.name)));
    else if (event.key === "Escape") setSelected(new Set());
    else return;
    event.preventDefault();
  };

  // "/" or Ctrl+L focuses the address bar, as in a browser.
  useEffect(() => {
    const onDocKey = (e: globalThis.KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
      if ((e.key === "l" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing)) {
        e.preventDefault();
        address.current?.focus();
        address.current?.select();
      }
    };
    document.addEventListener("keydown", onDocKey);
    return () => document.removeEventListener("keydown", onDocKey);
  }, []);

  const ctx: ChangeContext = { mode, account, dir: path, onJob: addJob, onDone: refresh };

  const sudo = mode === "root";
  const listingError = listing.error;

  return (
    <div className="mx-auto flex max-w-[96rem] flex-col gap-4">
      <PageHeader
        title="Files"
        description={
          mode === "root"
            ? "The whole server, as root."
            : `The whole server, as ${account} sees it over SSH: what ${account} can't open here, ls can't open either.`
        }
        help={<ExplorerGuide />}
        actions={
          isAdmin && !root.data?.always ? (
            mode === "root" ? null : (
              <Button variant="outline" onClick={() => void switchRoot(true)}>
                <ShieldAlert aria-hidden className="h-4 w-4" />
                View as root
              </Button>
            )
          ) : undefined
        }
      />
      {root.data?.on ? <RootBar secondsLeft={root.data.secondsLeft} always={root.data.always} pending={false} onOff={() => void switchRoot(false)} /> : null}

      <div className="flex flex-wrap items-start gap-2">
        <div className="flex gap-1">
          <Button size="icon" variant="ghost" aria-label="Back" title="Back (Alt+Left)" onClick={() => window.history.back()}>
            <ArrowLeft aria-hidden className="h-4 w-4" />
          </Button>
          <Button size="icon" variant="ghost" aria-label="Forward" title="Forward (Alt+Right)" onClick={() => window.history.forward()}>
            <ArrowRight aria-hidden className="h-4 w-4" />
          </Button>
          <Button size="icon" variant="ghost" aria-label="Up one folder" title="Up (Backspace)" disabled={path === "/"} onClick={() => go(parentOf(path))}>
            <ArrowUp aria-hidden className="h-4 w-4" />
          </Button>
        </div>
        <AddressBar path={path} home={home} homes={homes} mode={mode} onNavigate={go} inputRef={address} />
        <div className="flex gap-1">
          <Button size="icon" variant="ghost" aria-label="Copy path" title="Copy path" onClick={() => void navigator.clipboard.writeText(path).catch(() => undefined)}>
            <Copy aria-hidden className="h-4 w-4" />
          </Button>
          <Button size="icon" variant="ghost" aria-label="Refresh" title="Refresh" onClick={refresh}>
            <RefreshCw aria-hidden className="h-4 w-4" />
          </Button>
          <Button size="icon" variant="ghost" aria-label="Places" className="lg:hidden" onClick={() => setShowPlaces(!showPlaces)} aria-expanded={showPlaces}>
            <Menu aria-hidden className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <nav aria-label="Folder" className="flex flex-wrap items-center gap-1 font-mono text-sm">
        {crumbs(path).map((c, i) => (
          <span key={c.path} className="flex items-center gap-1">
            {i > 1 ? <span className="text-muted-foreground">/</span> : null}
            <button type="button" className="hover:underline aria-[current=page]:font-semibold" aria-current={c.path === path ? "page" : undefined} onClick={() => go(c.path)}>
              {c.name}
            </button>
          </span>
        ))}
      </nav>

      {/* The info panel sits beside the list only on screens wide enough to keep the list's columns readable. */}
      <div className="grid gap-4 lg:grid-cols-[13rem_1fr] 2xl:grid-cols-[13rem_1fr_22rem]">
        <aside className={cn("lg:block", showPlaces ? "block" : "hidden")}>
          <SideList current={path} home={home} pins={pins.data ?? []} onPin={(p, pinned) => void pin(p, pinned)} showApps={isAdmin} />
        </aside>

        <section
          aria-label="Folder contents"
          className={cn("flex min-w-0 flex-col gap-3", dragging && "rounded-md outline-2 outline-dashed outline-signal")}
          onDragOver={(e) => {
            if (!isAdmin) return;
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            if (!isAdmin) return;
            e.preventDefault();
            setDragging(false);
            void itemsFromDrop(e.dataTransfer).then(uploads.start);
          }}
        >
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label="Filter names"
              placeholder="Filter"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              className="h-8 w-40 rounded-md border border-input bg-surface px-2 text-sm"
            />
            <Button
              size="sm"
              variant={dotfiles ? "primary" : "outline"}
              aria-pressed={dotfiles}
              title="Show files whose names start with a dot (ls -a)"
              onClick={() => {
                setDotfiles(!dotfiles);
                try {
                  localStorage.setItem(DOTFILES_KEY, dotfiles ? "0" : "1");
                } catch {
                  // Storage blocked: the choice lasts for this page only.
                }
              }}
            >
              {dotfiles ? <Eye aria-hidden className="h-4 w-4" /> : <EyeOff aria-hidden className="h-4 w-4" />}
              Dotfiles
            </Button>
            <label className="flex items-center gap-1 text-xs text-muted-foreground">
              Sort
              <Select
                size="sm"
                aria-label="Sort"
                className="w-52"
                value={`${sort.key}:${sort.desc ? "desc" : "asc"}`}
                onChange={(v) => {
                  const [key, dir] = v.split(":");
                  setSort({ key: (key ?? "name") as SortKey, desc: dir === "desc" });
                }}
                options={SORT_OPTIONS}
              />
            </label>
            <Button size="sm" variant="outline" onClick={() => void countSizes()} title="du -sh for each folder here">
              <HardDrive aria-hidden className="h-4 w-4" />
              Folder sizes
            </Button>
            {isAdmin ? (
              <>
                <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "new-dir" })}>
                  <FolderPlus aria-hidden className="h-4 w-4" />
                  New folder
                </Button>
                <Button size="sm" variant="outline" onClick={() => setOpen({ kind: "new-file" })}>
                  <FilePlus aria-hidden className="h-4 w-4" />
                  New file
                </Button>
                <Button size="sm" variant="outline" onClick={() => fileInput.current?.click()}>
                  <Upload aria-hidden className="h-4 w-4" />
                  Upload
                </Button>
                <Button size="sm" variant="ghost" onClick={() => folderInput.current?.click()}>
                  <FolderInput aria-hidden className="h-4 w-4" />
                  Upload a folder
                </Button>
                <input ref={fileInput} type="file" multiple hidden onChange={(e) => e.target.files && void uploads.start(itemsFromInput(e.target.files))} />
                <input
                  ref={folderInput}
                  type="file"
                  hidden
                  // Not in React's types: lets the picker choose a folder.
                  {...{ webkitdirectory: "" }}
                  onChange={(e) => e.target.files && void uploads.start(itemsFromInput(e.target.files))}
                />
              </>
            ) : null}
          </div>

          {/*
            Always drawn, so the first click on a name doesn't push the list
            down under the pointer: that made the second click of a
            double-click land on another row, and files never opened.
          */}
          {listing.data && !first?.denied ? (
            <div className="flex min-h-[3.125rem] flex-wrap items-center gap-2 rounded-md border border-border bg-muted px-3 py-2 text-sm" aria-label="Selection">
              <span className="text-muted-foreground">
                {chosen.length > 0 ? (
                  `${chosen.length} chosen`
                ) : (
                  <>
                    <span className="md:hidden">Tap names to choose them; double-tap opens one.</span>
                    <span className="hidden md:inline">Click a name to choose it, Shift or Ctrl+click for several; double-click opens it.</span>
                  </>
                )}
              </span>
              {single && !isDirEntry(single) ? (
                <Button size="sm" variant="ghost" onClick={() => void download(single, "file")}>
                  <Download aria-hidden className="h-4 w-4" />
                  Download
                </Button>
              ) : null}
              {single && isDirEntry(single) ? (
                <>
                  <Button size="sm" variant="ghost" onClick={() => void download(single, "tar.gz")}>
                    <Download aria-hidden className="h-4 w-4" />
                    .tar.gz
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void download(single, "zip")}>
                    <Download aria-hidden className="h-4 w-4" />
                    .zip
                  </Button>
                </>
              ) : null}
              {isAdmin && single ? (
                <>
                  <Button size="sm" variant="ghost" onClick={() => setOpen({ kind: "move", entry: single })}>
                    <Pencil aria-hidden className="h-4 w-4" />
                    Rename or move
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setOpen({ kind: "copy", entry: single })}>
                    <Copy aria-hidden className="h-4 w-4" />
                    Copy
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setOpen({ kind: "chmod", entry: single })}>
                    <KeyRound aria-hidden className="h-4 w-4" />
                    Permissions
                  </Button>
                  {mode === "root" ? (
                    <Button size="sm" variant="ghost" onClick={() => setOpen({ kind: "chown", entry: single })}>
                      <UserCog aria-hidden className="h-4 w-4" />
                      Owner
                    </Button>
                  ) : null}
                  {ARCHIVE.test(single.name) && single.kind === "file" ? (
                    <Button size="sm" variant="ghost" onClick={() => setOpen({ kind: "extract", entry: single })}>
                      <PackageOpen aria-hidden className="h-4 w-4" />
                      Unpack
                    </Button>
                  ) : null}
                  <Button size="sm" variant="ghost" className="text-danger" onClick={() => setOpen({ kind: "delete", entry: single })}>
                    <Trash2 aria-hidden className="h-4 w-4" />
                    Delete
                  </Button>
                </>
              ) : null}
              {isAdmin && chosen.length > 0 ? (
                <Button size="sm" variant="ghost" onClick={() => setOpen({ kind: "compress", names: chosen.map((e) => e.name) })}>
                  <Archive aria-hidden className="h-4 w-4" />
                  Compress
                </Button>
              ) : null}
              {chosen.length > 1 ? (
                <>
                  <Button size="sm" variant="ghost" onClick={() => void downloadMany(chosen.map((e) => e.name), "tar.gz")}>
                    <Download aria-hidden className="h-4 w-4" />
                    .tar.gz
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => void downloadMany(chosen.map((e) => e.name), "zip")}>
                    <Download aria-hidden className="h-4 w-4" />
                    .zip
                  </Button>
                </>
              ) : null}
              {chosen.length > 1 && isAdmin ? (
                <>
                  <Button size="sm" variant="ghost" onClick={() => setOpen({ kind: "bulk-move", entries: chosen })}>
                    <FolderInput aria-hidden className="h-4 w-4" />
                    Move
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setOpen({ kind: "bulk-chmod", entries: chosen })}>
                    <KeyRound aria-hidden className="h-4 w-4" />
                    Permissions
                  </Button>
                  {mode === "root" ? (
                    <Button size="sm" variant="ghost" onClick={() => setOpen({ kind: "bulk-chown", entries: chosen })}>
                      <UserCog aria-hidden className="h-4 w-4" />
                      Owner
                    </Button>
                  ) : null}
                  <Button size="sm" variant="ghost" className="text-danger" onClick={() => setOpen({ kind: "bulk-delete", entries: chosen })}>
                    <Trash2 aria-hidden className="h-4 w-4" />
                    Delete
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}

          {error ? <ErrorState message={error} /> : null}
          {first?.note ? <p className="rounded-md border border-amber bg-amber-soft px-3 py-2 text-sm">{first.note}</p> : null}
          {listing.isPending ? <LoadingState label="Listing…" /> : null}
          {listingError ? <ErrorState message={listingError.message} /> : null}
          {first?.denied ? <DeniedNote denied={first.denied} canRoot={isAdmin} /> : null}
          {listing.data && !first?.denied ? (
            <>
              <FileList
                entries={entries}
                selected={selected}
                focused={focused}
                onSelect={(names, name) => {
                  setSelected(names);
                  setFocused(name);
                }}
                onOpen={openEntry}
                onKey={onKey}
              />
              <p className="text-xs text-muted-foreground">
                {(first?.total ?? 0).toLocaleString()} {first?.total === 1 ? "name" : "names"}
                {first?.truncated ? " (the first 100,000: use the terminal or search for the rest)" : ""}
                {first && first.realPath !== path ? ` · really ${first.realPath}` : ""}
              </p>
              {listing.hasNextPage ? (
                <Button size="sm" variant="outline" className="self-start" onClick={() => void listing.fetchNextPage()} isPending={listing.isFetchingNextPage}>
                  Load more
                </Button>
              ) : null}
            </>
          ) : null}

          <UploadList uploads={uploads} dir={path} account={account} />
          {sizesJob ? <SizesPanel id={sizesJob} dir={path} sudo={sudo} onClose={() => setSizesJob(undefined)} /> : null}
          {jobs.length > 0 ? (
            <ul aria-label="File jobs" className="flex flex-col gap-1 rounded-md border border-border bg-surface p-3">
              {jobs.map((id) => (
                <JobRow key={id} id={id} onDismiss={() => setJobs((all) => all.filter((j) => j !== id))} />
              ))}
            </ul>
          ) : null}
          <TerminalHint command={terminal.list(path, sudo)} />
          {/* Below the list, not above it: appearing on the first click mustn't move the rows. */}
          {chosen.length > 0 ? (
            <TerminalHint
              command={single ? terminal.download(pathOf(single), account, isDirEntry(single)) : terminal.downloadMany(chosen.map(pathOf), account)}
            />
          ) : null}
        </section>

        <aside className="flex min-w-0 flex-col gap-3 lg:col-span-2 2xl:col-span-1">
          <InfoPanel path={focusedEntry ? pathOf(focusedEntry) : path} mode={mode} isAdmin={isAdmin} />
        </aside>
      </div>

      {open?.kind === "preview" ? <FilePreview path={pathOf(open.entry)} mode={mode} isAdmin={isAdmin} onClose={() => setOpen(undefined)} /> : null}
      {open?.kind === "new-dir" || open?.kind === "new-file" ? (
        <NewDialog ctx={ctx} kind={open.kind === "new-dir" ? "dir" : "file"} onClose={() => setOpen(undefined)} />
      ) : null}
      {open?.kind === "move" || open?.kind === "copy" ? (
        <MoveDialog ctx={ctx} from={pathOf(open.entry)} copy={open.kind === "copy"} onClose={() => setOpen(undefined)} />
      ) : null}
      {open?.kind === "delete" ? <DeleteDialog ctx={ctx} entry={open.entry} onClose={() => setOpen(undefined)} /> : null}
      {open?.kind === "chmod" ? <ChmodDialog ctx={ctx} entry={open.entry} onClose={() => setOpen(undefined)} /> : null}
      {open?.kind === "chown" && accounts.data ? <ChownDialog ctx={ctx} entry={open.entry} accounts={accounts.data} onClose={() => setOpen(undefined)} /> : null}
      {open?.kind === "extract" ? <ExtractDialog ctx={ctx} entry={open.entry} onClose={() => setOpen(undefined)} /> : null}
      {open?.kind === "compress" ? <CompressDialog ctx={ctx} names={open.names} onClose={() => setOpen(undefined)} /> : null}
      {open?.kind === "bulk-move" ? <BulkMoveDialog ctx={ctx} entries={open.entries} onClose={() => setOpen(undefined)} /> : null}
      {open?.kind === "bulk-delete" ? <BulkDeleteDialog ctx={ctx} entries={open.entries} onClose={() => setOpen(undefined)} /> : null}
      {open?.kind === "bulk-chmod" ? <BulkChmodDialog ctx={ctx} entries={open.entries} onClose={() => setOpen(undefined)} /> : null}
      {open?.kind === "bulk-chown" && accounts.data ? (
        <BulkChownDialog ctx={ctx} entries={open.entries} accounts={accounts.data} onClose={() => setOpen(undefined)} />
      ) : null}

      <ReauthDialog open={password.asking} action="go on" onCancel={password.cancel} onConfirmed={() => void password.retry()} />
    </div>
  );
}

/** du -sh for each folder here, biggest first, as they come in. */
function SizesPanel({ id, dir, sudo, onClose }: { id: string; dir: string; sudo: boolean; onClose: () => void }) {
  const job = useJob(id).data;
  if (!job) return null;
  const biggest = job.sizes[0]?.size ?? 1;
  return (
    <section aria-label="Folder sizes" className="flex flex-col gap-2 rounded-md border border-border bg-surface p-3 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-medium">
          Sizes in {baseName(dir)}
          {job.state === "running" ? "… counting" : ""}
        </h2>
        <div className="flex gap-1">
          {job.state === "running" ? (
            <Button size="sm" variant="ghost" onClick={() => void explorerApi.cancelJob(id)}>
              Stop
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
      {job.error ? <p className="text-danger">{job.error}</p> : null}
      {job.message && job.state !== "running" ? <p className="text-xs text-muted-foreground">{job.message}</p> : null}
      <ul className="flex max-h-72 flex-col gap-1 overflow-auto font-mono text-xs">
        {job.sizes.map((s) => (
          <li key={s.name} className="grid grid-cols-[5rem_1fr] items-center gap-2">
            <span className="text-right">{formatBytes(s.size)}</span>
            <span className="relative truncate">
              <span aria-hidden className="absolute inset-y-0 left-0 rounded bg-signal-soft" style={{ width: `${Math.max(1, (s.size / biggest) * 100)}%` }} />
              <span className="relative">{s.name}</span>
            </span>
          </li>
        ))}
      </ul>
      <TerminalHint command={terminal.sizes(dir, sudo)} />
    </section>
  );
}
