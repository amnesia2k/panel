/** Links that look like the panel's buttons, for Sites, Apps and the rest. */
const linkShape = "inline-flex h-8 items-center gap-1.5 rounded-md border px-3 text-sm";
export const linkButton = `${linkShape} border-border bg-surface hover:bg-muted`;
// Its own colours only, never added on top of linkButton's: two bg- classes
// on one element is decided by stylesheet order, and bg-surface won, which
// left the primary button white on white (and dark on dark).
export const primaryLink = `${linkShape} border-transparent bg-signal-strong font-medium text-on-signal hover:opacity-90`;
