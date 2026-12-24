import { Boxes, FileText, Gauge, Globe, Rocket, Server, Settings, Wand2, type LucideIcon } from "lucide-react";

/** One sidebar entry. Items without `to` are on the roadmap and shown as "soon". */
export interface NavItem {
  label: string;
  icon: LucideIcon;
  to?: "/" | "/setup" | "/apps" | "/sites";
  /** Roadmap phase where the page arrives (TODO.md). */
  phase?: number;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { label: "Dashboard", icon: Gauge, to: "/" },
  { label: "Server setup", icon: Wand2, to: "/setup" },
  { label: "Apps", icon: Rocket, to: "/apps" },
  { label: "Sites", icon: Globe, to: "/sites" },
  { label: "Services", icon: Server, phase: 5 },
  { label: "Docker", icon: Boxes, phase: 5 },
  { label: "Logs", icon: FileText, phase: 5 },
  { label: "Settings", icon: Settings, phase: 6 },
];
