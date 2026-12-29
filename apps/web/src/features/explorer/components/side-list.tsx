import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Pin, PinOff } from "lucide-react";
import { appsQueryOptions, otherAppsQueryOptions } from "@/features/apps/apps-hooks";
import { cn } from "@/lib/cn";
import type { Pin as PinRow } from "../explorer-contracts";

interface Place {
  label: string;
  path: string;
  hint?: string;
}

/** Where people look first on a Linux server, with what each holds. */
const PLACES: Place[] = [
  { label: "/", path: "/", hint: "the whole system" },
  { label: "/etc", path: "/etc", hint: "settings" },
  { label: "/etc/nginx", path: "/etc/nginx", hint: "web server" },
  { label: "/var/www", path: "/var/www", hint: "websites and apps" },
  { label: "/var/log", path: "/var/log", hint: "logs" },
  { label: "/home", path: "/home", hint: "people's folders" },
  { label: "/srv", path: "/srv", hint: "served data" },
  { label: "/opt", path: "/opt", hint: "installed apps" },
];

interface SideListProps {
  current: string;
  home: string;
  pins: PinRow[];
  onPin: (path: string, pinned: boolean) => void;
  /** The Apps page is for admins; viewers don't ask for its lists. */
  showApps: boolean;
}

function PlaceLink({ path, label, hint, current }: Place & { current: string }) {
  return (
    <Link
      to="/files"
      search={{ path }}
      aria-current={current === path ? "page" : undefined}
      className={cn(
        "flex items-baseline gap-2 rounded px-2 py-1 font-mono text-xs hover:bg-muted",
        current === path && "bg-signal-soft font-semibold",
      )}
    >
      <span className="truncate">{label}</span>
      {hint ? <span className="truncate font-sans text-[11px] text-muted-foreground">{hint}</span> : null}
    </Link>
  );
}

/** Home, the usual system folders, the apps' folders and the account's pins. */
export function SideList({ current, home, pins, onPin, showApps }: SideListProps) {
  const apps = useQuery({ ...appsQueryOptions(), enabled: showApps });
  const others = useQuery({ ...otherAppsQueryOptions(), enabled: showApps });
  const pinned = pins.some((p) => p.path === current);
  // Deployed apps live in /var/www/<name> (AppSettings.Dir in the helper).
  const appDirs = [...(apps.data?.map((a) => `/var/www/${a.settings.name}`) ?? []), ...(others.data?.map((o) => o.dir) ?? [])];
  return (
    <nav aria-label="Places" className="flex flex-col gap-3 text-sm">
      <div className="flex flex-col gap-0.5">
        <PlaceLink label="~ (your home)" path={home} current={current} />
        {PLACES.map((p) => (
          <PlaceLink key={p.path} {...p} current={current} />
        ))}
      </div>
      {appDirs.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <p className="px-2 text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Apps</p>
          {[...new Set(appDirs)].map((dir) => (
            <PlaceLink key={dir} label={dir} path={dir} current={current} />
          ))}
        </div>
      ) : null}
      <div className="flex flex-col gap-0.5">
        <p className="px-2 text-[11px] font-medium tracking-wider text-muted-foreground uppercase">Pinned</p>
        {pins.map((p) => (
          <PlaceLink key={p.path} label={p.path} path={p.path} current={current} />
        ))}
        <button
          type="button"
          onClick={() => onPin(current, pinned)}
          className="flex items-center gap-1.5 rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          {pinned ? <PinOff aria-hidden className="h-3.5 w-3.5" /> : <Pin aria-hidden className="h-3.5 w-3.5" />}
          {pinned ? "Unpin this folder" : "Pin this folder"}
        </button>
      </div>
    </nav>
  );
}
