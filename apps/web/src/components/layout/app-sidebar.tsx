import { Link } from "@tanstack/react-router";
import { NAV_ITEMS } from "@/data/nav";
import { SITE } from "@/lib/site";

/** Main navigation. Roadmap items are listed but not yet links. */
export function AppSidebar() {
  return (
    // Sticky at full height: it stays in view while a long page scrolls. Only
    // the page moves; the sidebar scrolls on its own just if the window is
    // shorter than its links.
    <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col overflow-y-auto border-r border-border bg-surface md:flex">
      <div className="flex h-14 items-center gap-2.5 border-b border-border px-5">
        <img src="favicon.svg" alt="" className="h-7 w-7" />
        <span className="font-display text-lg font-semibold">{SITE.name}</span>
      </div>
      <nav aria-label="Main" className="flex flex-1 flex-col gap-0.5 p-3">
        {NAV_ITEMS.map((item) =>
          item.to ? (
            <Link
              key={item.label}
              to={item.to}
              className="flex items-center gap-3 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground"
              activeProps={{ className: "bg-signal-soft font-medium !text-signal-strong" }}
              // The dashboard is "/", which every path starts with.
              activeOptions={{ exact: item.to === "/" }}
            >
              <item.icon className="h-4 w-4" aria-hidden />
              {item.label}
            </Link>
          ) : (
            <span
              key={item.label}
              aria-disabled="true"
              title={`Arrives in phase ${item.phase}`}
              className="flex cursor-not-allowed items-center gap-3 rounded-md px-3 py-2 text-sm text-muted-foreground/60"
            >
              <item.icon className="h-4 w-4" aria-hidden />
              {item.label}
              <span className="ml-auto font-mono text-[10px] uppercase tracking-wide">soon</span>
            </span>
          ),
        )}
      </nav>
    </aside>
  );
}
