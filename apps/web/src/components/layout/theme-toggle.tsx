import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { applyTheme, nextTheme, readTheme, type Theme } from "@/lib/theme";

const THEME_ICON: Record<Theme, LucideIcon> = { system: Monitor, light: Sun, dark: Moon };
const THEME_LABEL: Record<Theme, string> = { system: "Match system", light: "Light", dark: "Dark" };

/** Cycles system → light → dark. The label names the current theme. */
export function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(readTheme);
  const Icon = THEME_ICON[theme];

  const onClick = () => {
    const next = nextTheme(theme);
    applyTheme(next);
    setTheme(next);
  };

  return (
    <Button variant="ghost" size="icon" aria-label={`Theme: ${THEME_LABEL[theme]}`} title={`Theme: ${THEME_LABEL[theme]}`} onClick={onClick}>
      <Icon className="h-4 w-4" aria-hidden />
    </Button>
  );
}
