import { Bell, Boxes, Database, FileText, FolderOpen, Gauge, Globe, Rocket, Server, Settings, Shield, SquareTerminal, Wand2, Wrench, type LucideIcon } from "lucide-react";

/** One sidebar entry. Items without `to` are on the roadmap and shown as "soon". */
export interface NavItem {
  label: string;
  icon: LucideIcon;
  to?: "/" | "/setup" | "/tools" | "/apps" | "/sites" | "/services" | "/docker" | "/databases" | "/files" | "/logs" | "/firewall" | "/settings" | "/alerts" | "/terminal";
  /** Roadmap phase where the page arrives (TODO.md). */
  phase?: number;
}

/** A labelled group of links, so the sidebar reads by what you came to do. */
export interface NavSection {
  label: string;
  items: readonly NavItem[];
}

export const NAV_SECTIONS: readonly NavSection[] = [
  { label: "Overview", items: [{ label: "Dashboard", icon: Gauge, to: "/" }] },
  {
    label: "Set up and deploy",
    items: [
      { label: "Server setup", icon: Wand2, to: "/setup" },
      { label: "Tools", icon: Wrench, to: "/tools" },
      { label: "Apps", icon: Rocket, to: "/apps" },
      { label: "Sites", icon: Globe, to: "/sites" },
    ],
  },
  {
    label: "Server",
    items: [
      { label: "Terminal", icon: SquareTerminal, to: "/terminal" },
      { label: "Services", icon: Server, to: "/services" },
      { label: "Docker", icon: Boxes, to: "/docker" },
      { label: "Databases", icon: Database, to: "/databases" },
      { label: "Files", icon: FolderOpen, to: "/files" },
      { label: "Logs", icon: FileText, to: "/logs" },
      { label: "Firewall", icon: Shield, to: "/firewall" },
      { label: "Alerts", icon: Bell, to: "/alerts" },
    ],
  },
  { label: "Panel", items: [{ label: "Settings", icon: Settings, to: "/settings" }] },
];
