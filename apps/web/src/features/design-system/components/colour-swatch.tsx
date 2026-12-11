import type { ColourToken } from "../design-tokens";
import { useCssVariable } from "../use-css-variable";

interface ColourSwatchProps {
  token: ColourToken;
}

/** One colour token: sample, name, live value, where it is used. */
export function ColourSwatch({ token }: ColourSwatchProps) {
  const value = useCssVariable(token.variable);
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border bg-surface p-3">
      <span aria-hidden className="h-10 w-10 shrink-0 rounded-md border border-border" style={{ background: `var(${token.variable})` }} />
      <div className="min-w-0">
        <p className="text-sm font-medium">{token.name}</p>
        <p className="font-mono text-xs text-muted-foreground">
          {token.variable} · {value}
        </p>
        <p className="text-xs text-muted-foreground">{token.usage}</p>
        {token.contrast ? <p className="text-xs text-muted-foreground">Contrast {token.contrast}</p> : null}
      </div>
    </div>
  );
}
