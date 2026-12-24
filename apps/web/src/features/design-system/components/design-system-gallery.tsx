import { type ReactNode, useState } from "react";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { Button } from "@/components/ui/button";
import { BUTTON_SIZES, BUTTON_VARIANTS } from "@/components/ui/button-variants";
import { Panel, PanelBody, PanelHeader } from "@/components/ui/panel";
import { InlineError } from "@/components/ui/inline-error";
import { ErrorState, LoadingState } from "@/components/ui/state-panels";
import { Select, SelectField } from "@/components/ui/select";
import { TextField } from "@/components/ui/text-field";
import { StatusBadge } from "@/components/ui/status-badge";
import { STATUS_TONES, type StatusTone } from "@/components/ui/status-tones";
import { COLOUR_TOKENS } from "../design-tokens";
import { ColourSwatch } from "./colour-swatch";

const TONE_LABEL: Record<StatusTone, string> = {
  neutral: "Stopped",
  healthy: "Running",
  attention: "Certificate expires in 9 days",
  danger: "nginx.service failed",
};

const ACCOUNTS = [
  { value: "ola", label: "ola", detail: "admin" },
  { value: "deploy", label: "deploy" },
  { value: "www-app", label: "www-app" },
];

/** Live selects, so the open list, keyboard and states can be tried. */
function SelectGallery() {
  const [account, setAccount] = useState("ola");
  const [lines, setLines] = useState("300");
  const [zone, setZone] = useState("");
  return (
    <div className="grid max-w-xl gap-4 sm:grid-cols-2">
      <SelectField label="Runs as" mono value={account} options={ACCOUNTS} hint="Server accounts, admins tagged." onChange={setAccount} />
      <SelectField
        label="Time zone"
        value={zone}
        options={["UTC", "Africa/Lagos", "Europe/London"].map((z) => ({ value: z, label: z }))}
        error={zone ? undefined : "Choose a time zone."}
        onChange={setZone}
      />
      <SelectField label="Branch" mono value="main" options={[{ value: "main", label: "main" }]} disabled onChange={() => undefined} />
      <div className="flex items-center gap-2 text-sm">
        Last
        <Select
          size="sm"
          className="w-24"
          aria-label="How many log lines"
          value={lines}
          options={["100", "300", "1000"].map((n) => ({ value: n, label: n }))}
          onChange={setLines}
        />
        lines
      </div>
    </div>
  );
}

interface GallerySectionProps {
  id: string;
  title: string;
  intro: string;
  children: ReactNode;
}

function GallerySection({ id, title, intro, children }: GallerySectionProps) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="flex flex-col gap-4 border-t border-border pt-8">
      <div>
        <h2 id={`${id}-title`} className="text-xl font-semibold">
          {title}
        </h2>
        <p className="text-sm text-muted-foreground">{intro}</p>
      </div>
      {children}
    </section>
  );
}

/** The whole design system with real panel content. Dev only. */
export function DesignSystemGallery() {
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-10 p-6">
      <header className="flex items-start justify-between gap-4">
        <div>
          <p className="font-mono text-xs uppercase tracking-widest text-signal-strong">Dev only</p>
          <h1 className="text-3xl font-semibold">Components</h1>
          <p className="text-sm text-muted-foreground">Every token and component, in both themes. Toggle the theme to check dark.</p>
        </div>
        <ThemeToggle />
      </header>

      <GallerySection id="colours" title="Colours" intro="Brand palette and where each colour is used. Values are read live from the current theme.">
        <div className="grid gap-3 sm:grid-cols-2">
          {COLOUR_TOKENS.map((token) => (
            <ColourSwatch key={token.variable} token={token} />
          ))}
        </div>
      </GallerySection>

      <GallerySection id="typography" title="Typography" intro="Space Grotesk for headings, Inter for text, JetBrains Mono for anything a server printed.">
        <Panel>
          <PanelBody className="flex flex-col gap-3 pt-5">
            <p className="font-display text-4xl font-semibold tracking-tight">Deploy app.example.com</p>
            <h2 className="text-2xl font-semibold">Server setup</h2>
            <h3 className="text-lg font-semibold">Firewall</h3>
            <p className="max-w-prose text-base">
              The panel allows your SSH port before it turns the firewall on, so you can't lock yourself out. Ports 80 and 443 are opened for
              your sites.
            </p>
            <p className="text-sm text-muted-foreground">Last checked 2 minutes ago.</p>
            <pre className="scroll-area overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs">
              {"nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful"}
            </pre>
          </PanelBody>
        </Panel>
      </GallerySection>

      <GallerySection id="brand-kit" title="Brand kit" intro="Highlight, focus rings, scrollbars and form accents.">
        <div className="grid gap-4 md:grid-cols-2">
          <Panel>
            <PanelHeader title="Selection" />
            <PanelBody>
              <p className="text-sm">Select this sentence: the highlight is amber with ink text on both themes.</p>
            </PanelBody>
          </Panel>
          <Panel>
            <PanelHeader title="Focus rings (press Tab)" />
            <PanelBody className="flex flex-wrap items-center gap-3">
              <Button variant="outline">On surface</Button>
              <div data-tone="ink" className="rounded-md bg-ink p-3">
                <Button variant="ghost" className="text-white">
                  On ink
                </Button>
              </div>
            </PanelBody>
          </Panel>
          <Panel>
            <PanelHeader title="Scroll area" />
            <PanelBody>
              <div className="scroll-area h-28 overflow-y-auto rounded-md bg-muted p-3 font-mono text-xs">
                {Array.from({ length: 30 }, (_, i) => (
                  <p key={i}>{`Dec 11 17:${String(i).padStart(2, "0")}:04 panel-helper[812]: rpc call method=system.ping ok=true`}</p>
                ))}
              </div>
            </PanelBody>
          </Panel>
          <Panel>
            <PanelHeader title="Form accents" />
            <PanelBody className="flex flex-col gap-3 text-sm">
              <label className="flex items-center gap-2">
                <input type="checkbox" defaultChecked /> Renew certificates automatically
              </label>
              <label className="flex flex-col gap-1">
                Swap size
                <input type="range" min={0} max={8} defaultValue={2} />
              </label>
              <label className="flex flex-col gap-1">
                Domain
                <input className="rounded-md border border-input bg-surface px-3 py-2" defaultValue="app.example.com" />
              </label>
            </PanelBody>
          </Panel>
        </div>
      </GallerySection>

      <GallerySection id="buttons" title="Buttons" intro="Every variant and size, plus pending and disabled.">
        <div className="flex flex-col gap-3">
          {BUTTON_VARIANTS.map((variant) => (
            <div key={variant} className="flex flex-wrap items-center gap-3">
              <span className="w-20 font-mono text-xs text-muted-foreground">{variant}</span>
              {BUTTON_SIZES.filter((size) => size !== "icon").map((size) => (
                <Button key={size} variant={variant} size={size}>
                  Apply changes
                </Button>
              ))}
              <Button variant={variant} isPending pendingLabel="Applying…">
                Apply changes
              </Button>
              <Button variant={variant} disabled>
                Apply changes
              </Button>
            </div>
          ))}
        </div>
      </GallerySection>

      <GallerySection id="fields" title="Text fields" intro="Label, hint and error are linked to the input for screen readers.">
        <div className="grid max-w-xl gap-4 sm:grid-cols-2">
          <TextField label="Username" defaultValue="deploy" autoComplete="off" />
          <TextField label="Claim token" className="font-mono" hint="Printed by the installer." autoComplete="off" />
          <TextField label="Domain" defaultValue="app.example" error="Enter a full domain, for example app.example.com." />
          <TextField label="Port" defaultValue="3000" disabled />
        </div>
      </GallerySection>

      <GallerySection id="selects" title="Selects" intro="The one dropdown: arrows, Home/End, Enter, Escape and type-ahead work like a native select.">
        <SelectGallery />
      </GallerySection>

      <GallerySection id="badges" title="Status badges" intro="The label carries the meaning; colour backs it up.">
        <div className="flex flex-wrap gap-3">
          {STATUS_TONES.map((tone) => (
            <StatusBadge key={tone} tone={tone}>
              {TONE_LABEL[tone]}
            </StatusBadge>
          ))}
        </div>
      </GallerySection>

      <GallerySection id="panels" title="Panels and states" intro="Loading and error states inside a panel.">
        <div className="grid gap-4 sm:grid-cols-2">
          <Panel>
            <PanelHeader title="Privileged helper" />
            <PanelBody>
              <LoadingState label="Checking…" />
            </PanelBody>
          </Panel>
          <Panel>
            <PanelHeader title="Panel API" />
            <PanelBody>
              <ErrorState message="The panel can't be reached. Check your connection." />
            </PanelBody>
          </Panel>
          <Panel>
            <PanelHeader title="After a failed action" />
            <PanelBody>
              <InlineError>Port 22 lets SSH in, so it can&apos;t be denied.</InlineError>
            </PanelBody>
          </Panel>
        </div>
      </GallerySection>
    </div>
  );
}
