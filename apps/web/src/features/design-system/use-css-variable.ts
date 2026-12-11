import { useSyncExternalStore } from "react";

/** Re-reads when <html>'s class changes (the theme toggle), so swatches follow the theme. */
function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

/** The current value of a CSS custom property on <html>. */
export function useCssVariable(variable: string): string {
  return useSyncExternalStore(subscribe, () =>
    getComputedStyle(document.documentElement).getPropertyValue(variable).trim(),
  );
}
