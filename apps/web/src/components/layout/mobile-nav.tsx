import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { SidebarNav } from "./app-sidebar";

interface MobileNavProps {
  open: boolean;
  onClose: () => void;
}

/**
 * The sidebar as a drawer on phones, where there is no room for it. A modal
 * <dialog>: focus stays inside, Escape and a tap outside close it, and the
 * page behind can't be reached until it does.
 */
export function MobileNav({ open, onClose }: MobileNavProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-label="Menu"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="m-0 h-dvh max-h-none w-72 max-w-[85vw] border-r border-border bg-surface p-0 text-foreground backdrop:bg-black/55 open:block md:hidden"
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close menu"
        className="absolute top-3.5 right-3 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        <X aria-hidden className="h-4 w-4" />
      </button>
      <SidebarNav onNavigate={onClose} />
    </dialog>
  );
}
