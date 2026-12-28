import { Command } from "@/components/help/help-guide";

/** "In a terminal: …" under an action: the same thing done over SSH. */
export function TerminalHint({ command }: { command: string }) {
  return <Command label="In a terminal:" text={command} />;
}
