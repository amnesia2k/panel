import type { ReactNode } from "react";

interface PageHeaderProps {
  title: ReactNode;
  /** One or two sentences: what this page is for. */
  description?: ReactNode;
  /** A HelpGuide for the page, shown under the description. */
  help?: ReactNode;
  /** The page's main actions, on the right (below the title on phones). */
  actions?: ReactNode;
  /** A small line above the title, such as a back link. */
  eyebrow?: ReactNode;
}

/** The top of every page, so each one starts the same way. */
export function PageHeader({ title, description, help, actions, eyebrow }: PageHeaderProps) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1">
        {eyebrow ? <div className="mb-1 text-sm">{eyebrow}</div> : null}
        <h1 className="text-2xl font-semibold md:text-[1.75rem]">{title}</h1>
        {description ? <p className="max-w-2xl text-sm text-muted-foreground">{description}</p> : null}
        {help ? <div className="-ml-1.5 pt-1">{help}</div> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
