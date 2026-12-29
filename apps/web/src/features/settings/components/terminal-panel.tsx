import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { TERMINAL_ITEMS, type TerminalItem } from "../terminal-settings";
import { TerminalGuide } from "./terminal-guide";

/** Settings › Your account and terminal: links to each recipe or page. */
export function TerminalPanel() {
  return (
    <Panel>
      <PanelHeader title="Your account and terminal" />
      <PanelBody className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          What you would otherwise set up over SSH. Each one is previewed before it runs and can be undone from its job page.
        </p>
        <p className="text-sm">
          <Link to="/terminal" className="text-signal-strong hover:underline">
            Try it now in the browser terminal
          </Link>{" "}
          <span className="text-muted-foreground">(your shell, theme and editor, as SSH gives them).</span>
        </p>
        <TerminalGuide />
        <ul className="grid gap-2 sm:grid-cols-2">
          {TERMINAL_ITEMS.map((item) => (
            <li key={item.title}>
              <ItemLink item={item} />
            </li>
          ))}
        </ul>
      </PanelBody>
    </Panel>
  );
}

const CARD = "flex h-full items-start justify-between gap-3 rounded-md border border-border px-4 py-3 text-sm hover:bg-muted/40";

function ItemLink({ item }: { item: TerminalItem }) {
  const body = (
    <>
      <span className="flex flex-col gap-0.5">
        <span className="font-medium">{item.title}</span>
        <span className="text-muted-foreground">{item.description}</span>
      </span>
      <ChevronRight aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
    </>
  );
  if (item.recipe) {
    return (
      <Link to="/settings/terminal/$recipeId" params={{ recipeId: item.recipe }} className={CARD}>
        {body}
      </Link>
    );
  }
  return (
    <Link to="/tools/$toolId" params={{ toolId: item.toolId ?? "" }} className={CARD}>
      {body}
    </Link>
  );
}
