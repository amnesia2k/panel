import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatLeft } from "../explorer-format";
import { useCountdown } from "../explorer-hooks";


interface RootBarProps {
  secondsLeft: number;
  always: boolean;
  onOff: () => void;
  pending: boolean;
}

/**
 * The red bar while View as root is on: everything here acts as root, so
 * it must never be mistaken for the account's own view.
 */
export function RootBar({ secondsLeft, always, onOff, pending }: RootBarProps) {
  const left = useCountdown(always ? undefined : secondsLeft);
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-md bg-danger px-4 py-2 text-sm font-medium text-background">
      <ShieldAlert aria-hidden className="h-4 w-4" />
      <span className="flex-1">
        {always
          ? "You are logged in as root: everything here acts as root."
          : `View as root is on: reads and changes act as root. It turns off in ${formatLeft(left)}.`}
      </span>
      {always ? null : (
        <Button size="sm" variant="outline" className="text-foreground" onClick={onOff} isPending={pending} pendingLabel="Switching off…">
          Switch off
        </Button>
      )}
    </div>
  );
}
