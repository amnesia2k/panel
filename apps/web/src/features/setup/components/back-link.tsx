import { Link } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import type { BackLink } from "../setup-order";

const CLASS = "flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground";

/** "← Sites", "← Settings": Settings links open the tab the page came from. */
export function BackLinkView({ back }: { back: BackLink }) {
  const content = (
    <>
      <ArrowLeft aria-hidden className="h-4 w-4" />
      {back.label}
    </>
  );
  if (back.to === "/settings") {
    return (
      <Link to="/settings" search={{ tab: back.settingsTab ?? "account" }} className={CLASS}>
        {content}
      </Link>
    );
  }
  return (
    <Link to={back.to} className={CLASS}>
      {content}
    </Link>
  );
}
