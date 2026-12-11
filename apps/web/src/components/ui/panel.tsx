import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/cn";

/** A bordered surface for one block of content. */
export function Panel({ className, ...props }: ComponentProps<"section">) {
  return <section className={cn("rounded-lg border border-border bg-surface", className)} {...props} />;
}

interface PanelHeaderProps {
  title: string;
  icon?: ReactNode;
}

/** Small uppercase-free heading row with an optional icon on the right. */
export function PanelHeader({ title, icon }: PanelHeaderProps) {
  return (
    <header className="flex items-center justify-between gap-2 px-5 pt-4">
      <h2 className="font-sans text-sm font-medium tracking-normal text-muted-foreground">{title}</h2>
      {icon ? <span className="text-muted-foreground">{icon}</span> : null}
    </header>
  );
}

/** Padded body of a panel. */
export function PanelBody({ className, ...props }: ComponentProps<"div">) {
  return <div className={cn("px-5 pb-5 pt-2", className)} {...props} />;
}
