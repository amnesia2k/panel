import type { Mode } from "./explorer-api";
import { useInfo } from "./explorer-hooks";

/** What every change dialog needs from the page. */
export interface ChangeContext {
  mode: Mode;
  /** Who a change runs as (the account, the app folder's owner, or root). */
  account: string;
  /** The open folder. */
  dir: string;
  onJob: (id: string) => void;
  onDone: () => void;
}

export interface Base {
  ctx: ChangeContext;
  onClose: () => void;
}

/**
 * Who a change at target runs as and why it is protected, from the
 * helper's info (an app folder's owner, root, or the account).
 */
export function useTarget(ctx: ChangeContext, target: string): { account: string; protectedReason: string } {
  const info = useInfo(target, ctx.mode).data;
  return { account: info?.writeAs || ctx.account, protectedReason: info?.protected ?? "" };
}
