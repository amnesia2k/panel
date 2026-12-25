import { Link } from "@tanstack/react-router";
import { ArrowUpCircle } from "lucide-react";
import { useUpdateOverview } from "../updates-hooks";

/** In the top bar when a newer release exists, linking to Settings → Updates. */
export function UpdateBadge() {
  const overview = useUpdateOverview();
  if (!overview.data?.available || !overview.data.latest) return null;
  return (
    <Link
      to="/settings"
      search={{ tab: "updates" }}
      className="inline-flex items-center gap-1.5 rounded-full bg-signal-soft px-2.5 py-1 text-xs font-medium text-signal-strong hover:opacity-90"
      title={`Panel ${overview.data.latest.version} is available`}
    >
      <ArrowUpCircle aria-hidden className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">Update available</span>
    </Link>
  );
}
