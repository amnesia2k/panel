/** One colour token as shown on the dev components page. */
export interface ColourToken {
  /** CSS custom property, e.g. "--signal". */
  variable: string;
  name: string;
  usage: string;
  /** For text colours: WCAG contrast ratio, kept in step with styles.css. */
  contrast?: string;
}

export const COLOUR_TOKENS: readonly ColourToken[] = [
  { variable: "--background", name: "Background", usage: "Page background" },
  { variable: "--surface", name: "Surface", usage: "Panels, sidebar, top bar" },
  { variable: "--muted", name: "Muted", usage: "Hover fills, scrollbar track" },
  { variable: "--border", name: "Border", usage: "Panel and field borders" },
  { variable: "--foreground", name: "Foreground", usage: "Body text", contrast: "16.4:1 light · 16.4:1 dark (on background)" },
  { variable: "--muted-foreground", name: "Muted foreground", usage: "Secondary text, labels", contrast: "5.8:1 light · 7.4:1 dark (on background)" },
  { variable: "--signal", name: "Signal", usage: "Primary actions, healthy status dot, scrollbar thumb" },
  { variable: "--signal-strong", name: "Signal strong", usage: "Signal-coloured text, focus ring", contrast: "6.4:1 light · 11.4:1 dark (on surface)" },
  { variable: "--signal-soft", name: "Signal soft", usage: "Healthy badge and active nav fill" },
  { variable: "--amber", name: "Amber", usage: "Text highlight, attention dot, focus ring on ink" },
  { variable: "--amber-strong", name: "Amber strong", usage: "Attention text", contrast: "5.9:1 light · 11.5:1 dark (on surface)" },
  { variable: "--amber-soft", name: "Amber soft", usage: "Attention badge fill" },
  { variable: "--danger", name: "Danger", usage: "Errors, failed status", contrast: "6.5:1 light · 7.2:1 dark (on surface)" },
  { variable: "--danger-soft", name: "Danger soft", usage: "Danger badge fill" },
];
