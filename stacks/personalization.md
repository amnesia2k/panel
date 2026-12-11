# Personalization: making a site feel like the brand

Every public-facing site gets a crafted feel: custom cursor, motion with a
personality, small details nobody asked for. This guide is how to build that
without hurting accessibility, performance or SEO.

References (newest first):
- **bread-hope-life** (`page/`): the base for infrastructure: tokens, reveal
  system, cursor, scrollbar, fonts, dev components page, Playwright + axe.
- **pampam** (`pampam-website`): the model for concept work: one brand
  metaphor (a vinyl DJ set) drives every animation; `docs/creative-plan.md`.
- **portfolio** (`portfolio-page`): intro doors, magnetic links, Motion
  variants. Older naming (PascalCase files), so copy ideas, not file names.

Two levels:

- **Every web app**, dashboards included: brand fonts, brand highlight colour,
  brand focus ring, themed scrollbars, and the `/dev/components` page
  (§8, §9).
- **Public sites** (marketing, portfolio, campaign, landing) also get the full
  crafted layer: custom cursor, custom page scrollbar, reveals, intro,
  transitions and the brand metaphor (all sections).

Nothing here is stock. If a choice looks like a default (Inter + blue
highlight + grey scrollbar), it hasn't been designed yet.

## 1. Start with the metaphor, write it down

Before any code, write `docs/creative-plan.md`: the brand's one idea and how
it shows up in motion, cursor, sound and copy.

- pampam keeps time: `BPM = 122`, every loop is a multiple of the beat,
  buttons have record-sleeve offset shadows, reveals are named `stamp`,
  `crate`, `sweep`.
- bread-hope-life: a gold heart cursor trailed by teal "crumbs"; a red halo
  over donate buttons.
- portfolio: doors that open on the first visit.

Personality lives in the **tokens** (ease curves, durations, colours, cursor
shape). Ease curves are allowed to differ between brands; that's the point.

## 2. Layout

```
src/
  components/
    ui/          button.tsx, badge.tsx …            (cva variants, cn())
    layout/      custom-cursor.tsx, page-scrollbar.tsx, site-header.tsx …
    motion/      reveal.tsx, stagger.tsx, reveal-observer.tsx, marquee.tsx,
                 page-transition.tsx, parallax.tsx, count-up.tsx
    sections/  cards/  media/  icons/
  lib/
    motion.ts            TS mirror of the motion tokens (springs, Motion variants)
    site.ts              SITE const + showDevRoutes
    use-reduced-motion.ts
  styles/ or app/globals.css   tokens (@theme), effects, reduced-motion kill switch LAST
  app/(site)/dev/components/page.tsx   the dev-only component gallery (§9)
```

kebab-case files, PascalCase exports, like everywhere else.

## 3. Tokens

Tailwind v4 `@theme`, with the default palette wiped so only brand colours exist:

```css
@theme {
  --color-*: initial;
  --color-ink: #1b1a17;
  --color-amber: #f2b33d;
  --color-amber-strong: #a86b00;   /* 4.8:1 on paper: use for text */
  --color-paper: #fffaf0;

  --text-display: clamp(2.75rem, 1.9rem + 3.8vw, 5.5rem);   /* 360 → 1440px */
  --text-display--line-height: 1.02;
  --text-h2: clamp(1.9rem, 1.5rem + 1.8vw, 3rem);

  --ease-out-expo: cubic-bezier(0.16, 1, 0.3, 1);
  --ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
  --duration-reveal: 800ms;
  --stagger-step: 70ms;
}
```

- Every colour that carries text has a contrast-safe `-strong` variant, with
  the ratio in a comment.
- Fluid type scale with `clamp()`; extend `cn()`'s tailwind-merge config so
  custom `text-*` sizes don't get merged away with colour classes.
- Motion tokens exist once in CSS; `lib/motion.ts` mirrors the few values
  Motion needs in JS (keep the two in sync, and make sure the file exists).
- One fixed `color-scheme` per site unless the brand needs a dark mode.

## 4. Reveals (scroll-in)

One system per site, a few variants with brand names. Preferred engine: **CSS
+ one shared observer** (works without JS, no animation library on the page):

```tsx
// components/motion/reveal.tsx (server component)
interface RevealProps {
  as?: ElementType;
  variant?: "up" | "left" | "right" | "fade" | "scale";
  delay?: number;            // seconds
  className?: string;
  children: ReactNode;
}
export function Reveal({ as: Tag = "div", variant = "up", delay = 0, className, children }: RevealProps) {
  return (
    <Tag data-reveal={variant} style={{ "--reveal-delay": `${delay}s` } as CSSProperties} className={className}>
      {children}
    </Tag>
  );
}
```

```css
[data-reveal] { opacity: 0; translate: 0 1.25rem;
  transition: opacity var(--duration-reveal) var(--ease-out-expo) var(--reveal-delay, 0s),
              translate var(--duration-reveal) var(--ease-out-expo) var(--reveal-delay, 0s); }
[data-reveal][data-revealed] { opacity: 1; translate: 0 0; }
```

- `reveal-observer.tsx` (client, mounted once in the root layout): one
  `IntersectionObserver` sets `data-revealed`, a `MutationObserver` picks up
  new nodes after navigation.
- A `<noscript><style>[data-reveal]{opacity:1;translate:none}</style></noscript>`
  in the layout.
- Stagger = index × `--stagger-step`, capped (12 items) so long lists don't wait.
- **Never wrap the LCP element** (hero heading/image) in a reveal.
- Motion (`whileInView`) is fine when a variant needs springs or masks; then
  use `LazyMotion` + `m.*` with `strict`, loaded only in that component.

## 5. Custom cursor

`components/layout/custom-cursor.tsx`, mounted once in the root layout after
`{children}`. The shape is the brand (SVG), modes live in `data-mode`.

```tsx
"use client";
const CURSOR_QUERY =
  "(any-hover: hover) and (any-pointer: fine) and (prefers-reduced-motion: no-preference) and (forced-colors: none)";
const NATIVE_CURSOR_TARGETS = "input, textarea, select, iframe, [contenteditable]";
const TRAIL_EASE = 0.24; // fraction of the gap the trail closes per frame

/** Brand cursor for mouse users only; hands control back to the native cursor whenever it would get in the way. */
export function CustomCursor() {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    const media = window.matchMedia(CURSOR_QUERY);
    if (!root) return;
    let frame = 0;
    let target = { x: 0, y: 0 };
    let trail = { x: 0, y: 0 };

    const place = (el: HTMLElement, p: { x: number; y: number }) => {
      el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0) translate(-50%, -50%)`;
    };
    const tick = () => {
      trail = { x: trail.x + (target.x - trail.x) * TRAIL_EASE, y: trail.y + (target.y - trail.y) * TRAIL_EASE };
      place(root.querySelector<HTMLElement>("[data-trail]")!, trail);
      // Only keep the loop running while the trail is still catching up.
      frame = Math.hypot(target.x - trail.x, target.y - trail.y) > 0.5 ? requestAnimationFrame(tick) : 0;
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return hide();
      const over = event.target as Element;
      if (over.closest(NATIVE_CURSOR_TARGETS)) return hide();
      show();
      target = { x: event.clientX, y: event.clientY };
      place(root.querySelector<HTMLElement>("[data-dot]")!, target);
      root.dataset.mode = over.closest("[data-cursor]")?.getAttribute("data-cursor") ?? (over.closest("a, button") ? "link" : "page");
      if (!frame) frame = requestAnimationFrame(tick);
    };
    const show = () => document.documentElement.classList.add("has-custom-cursor");
    const hide = () => document.documentElement.classList.remove("has-custom-cursor");

    const enable = () => {
      if (!media.matches) return hide();
      root.showPopover(); // top layer: stays above open <dialog>s
      window.addEventListener("pointermove", onMove, { passive: true });
    };
    enable();
    media.addEventListener("change", enable);
    window.addEventListener("keydown", hide);
    window.addEventListener("blur", hide);
    document.addEventListener("pointerleave", hide);
    return () => { /* remove every listener, cancelAnimationFrame(frame), hide() */ };
  }, []);

  return (
    <div ref={rootRef} className="site-cursor" aria-hidden popover="manual" data-mode="page">
      <span data-dot />
      <span data-trail />
    </div>
  );
}
```

```css
.site-cursor { display: none; pointer-events: none; }
html.has-custom-cursor, html.has-custom-cursor * { cursor: none !important; }
html.has-custom-cursor .site-cursor { display: block; }
html.has-custom-cursor :is(input, textarea, select, [contenteditable]) { cursor: auto !important; }
```

- No React state for position: direct `transform` writes, `will-change:
  transform` on the moving parts only.
- Re-check the mode on scroll (`elementFromPoint`) so it updates when content
  moves under a still mouse. Re-raise the popover when a dialog opens.
- Mark special targets in markup: `data-cursor="donate"`, `data-cursor="project"`.
- Cheap alternative for simple brands: PNG cursors in CSS inside the same
  media query (pampam: `cursor: url("/assets/vinyl-cursor.png") 16 16, default`).

## 6. Intro / preloader (optional, once per session)

- An inline `<head>` script sets `html[data-intro="play"]` before first paint,
  only on the first visit this session (`sessionStorage`), only without
  reduced motion (portfolio: only on `/` with no hash).
  `suppressHydrationWarning` on `<html>`.
- CSS shows the overlay only in that state, plus a failsafe so a JS failure can
  never trap the page: `animation: intro-failsafe 0.01s 5s forwards`.
- GSAP (`useGSAP`) runs the intro choreography only. It waits for the hero
  image (`img.decode()`, max ~1.2s), any key/click/scroll skips to the end,
  then it hands off to Motion through a tiny `useSyncExternalStore` store
  (`playing → opening → done`). GSAP is not used elsewhere.

## 7. Page transitions

- React `<ViewTransition>` wrapped inside each `page.tsx` (not the layout),
  animated with `::view-transition-old/new` CSS; shared elements (card →
  hero) via a `.morph` name.
- Fancy version (pampam): the detail page grows out of the clicked element
  with WAAPI on the view-transition pseudos.
- Dialog routes (intercepting `@modal/(.)work/[slug]`) animate with
  `@starting-style` + `transition-behavior: allow-discrete`.
- Durations are 0 under reduced motion.

## 8. The brand kit (fonts, highlight, focus, scrollbar)

These are the details people notice without knowing why. Every one is a
token or a few lines of CSS, so there is no excuse to ship the default.

### 8.1 Fonts: a creative display face + a calm text face

Pick a display face with character and a quiet, readable text face. A third
"accent" face (script, mono) is allowed for one job only.

| Site | Display | Text | Accent |
|---|---|---|---|
| portfolio | URW Gothic Demi (local) | system-ui | mono for code |
| pampam | Barlow Condensed Black (self-hosted), uppercase, tight | DM Sans | none |
| bread-hope-life | Manrope | Inter | Reey script, subset to the "Watch Video" glyphs |

```ts
// src/app/layout.tsx (Next): load through next/font so files are self-hosted and preloaded
import { Inter, Manrope } from "next/font/google";
import localFont from "next/font/local";

const display = Manrope({ variable: "--font-manrope", subsets: ["latin"], display: "swap" });
const text = Inter({ variable: "--font-inter", subsets: ["latin"], display: "swap" });
// Script face used on one button only: subset it to those glyphs and don't preload it.
const script = localFont({
  src: "../assets/fonts/reey-watch-video.woff2",
  variable: "--font-reey",
  display: "swap",
  preload: false,
});
// <html className={`${display.variable} ${text.variable} ${script.variable}`}>
```

```css
@theme {
  --font-display: var(--font-manrope), ui-sans-serif, system-ui, sans-serif;
  --font-sans: var(--font-inter), ui-sans-serif, system-ui, sans-serif;
  --font-script: var(--font-reey), "Brush Script MT", cursive;
}
h1, h2, h3 { font-family: var(--font-display); text-wrap: balance; }
```

- Fonts are **self-hosted** woff2 (`next/font`, or `@font-face` +
  `font-display: swap` in TanStack/Vite). Never a Google Fonts `<link>`.
- Keep the font file's licence next to it (`src/fonts/LICENSE-*.txt`).
- Subset decorative faces to the glyphs you use; `preload: false` for any
  face that isn't above the fold.
- Each fallback stack ends in a similar-shaped system font, so the swap
  doesn't jump.
- Display type gets its own tracking and leading (`letter-spacing: -.05em`,
  `line-height: .8–1.05`); that's a big part of the personality.

### 8.2 Highlight and focus

```css
/* Brand text highlight: readable on light and dark sections. */
::selection { background-color: var(--color-amber); color: var(--color-ink); text-shadow: none; }

:focus-visible { outline: 2px solid var(--color-teal-strong); outline-offset: 3px; border-radius: 4px; }
/* Dark sections flip the ring so it stays visible. */
[data-tone="ink"] :focus-visible, [data-tone="pine"] :focus-visible { outline-color: var(--color-amber); }
```

- The highlight is a brand colour pair with at least 4.5:1 contrast
  (portfolio: white on leaf green; pampam: white on red; bread-hope-life:
  ink on amber).
- `accent-color` and `caret-color` set to the brand on forms, so checkboxes,
  ranges and the caret match.
- `button:not(:disabled) { cursor: pointer; }`: Tailwind 4 resets it.
- `-webkit-tap-highlight-color: transparent` on links and buttons, with
  `:active` feedback instead.

### 8.3 Scrollbars

Two levels; pick per site.

**A. Themed native bar (every app, CSS only).** pampam draws a mixer
fader: dark slot with a centre groove, red cap with a white cue line.

```css
/* Chromium ignores ::-webkit-scrollbar once scrollbar-color is set, so the
   standard properties go only where the webkit selector is unknown. */
::-webkit-scrollbar { width: 14px; height: 12px; }
::-webkit-scrollbar-track { background: var(--color-ink); }
::-webkit-scrollbar-thumb { min-height: 52px; border: 3px solid var(--color-ink); border-radius: 999px; background: var(--color-amber); }
::-webkit-scrollbar-thumb:hover { background: var(--color-amber-strong); }
@supports not selector(::-webkit-scrollbar) {
  :root { scrollbar-color: var(--color-amber) var(--color-ink); }
}
/* Inner scroll areas (menus, drawers, dialogs): slim themed natives. */
.scroll-area { scrollbar-width: thin; scrollbar-color: rgb(14 111 124 / .6) transparent; }
```

**B. Custom floating page scrollbar (public sites).** bread-hope-life
(teal pill, gold on hover/drag) and portfolio (soft leaf-green marker, with
a horizontal variant for the screenshot strip).

1. A pre-paint inline script in the root layout adds the class, so the native
   bar is hidden with no layout shift:
   ```ts
   const scrollbarBootstrap = `try{if(matchMedia("(any-pointer: fine) and (forced-colors: none)").matches)document.documentElement.classList.add("has-page-scrollbar")}catch(e){}`;
   ```
2. CSS hides the native bar only under that class:
   `html.has-page-scrollbar { scrollbar-width: none; }` +
   `html.has-page-scrollbar::-webkit-scrollbar { display: none; }`.
3. `components/layout/page-scrollbar.tsx` renders one `aria-hidden` thumb,
   `position: fixed`, sized and moved with `--thumb-size` /
   `--thumb-offset` (`translateY`), min size 48px:
   - measures on resize, on a `ResizeObserver` on `body` and when the media
     query changes; hides itself when the page doesn't scroll;
   - drag with `setPointerCapture`, `cursor: grab` → `grabbing`;
   - wheel over the thumb scrolls the page (`passive: false`);
   - keyboard, touch and screen readers keep the page's own scrolling.
4. Touch devices and forced colours keep the native bar (fall back to A).

Copy bread-hope-life's `page-scrollbar.tsx` as the starting point. Portfolio's
`lib/use-custom-scrollbar.ts` is the hook version for scroll containers.

### 8.4 Other touches

| Touch | How |
|---|---|
| Magnetic hover | `--mx` / `--my` set on `pointermove` (mouse only), `translate` in CSS |
| Press feedback | `active:scale-[0.97]`, offset shadows that press in, icons nudging on hover with `--ease-spring` |
| Link underlines | animated (`clip-path` / squiggle on hover, portfolio nav) rather than the default underline |
| Grain | `body::after` with an SVG `feTurbulence` data URI at ~0.07 opacity |
| Marquee | pure CSS, children duplicated with the copy `aria-hidden` + `inert`, pauses on hover/focus, no `mask-image` (it forces repaints) |
| Counters | rAF count-up, server-renders the final number, skips when already in view or reduced motion |
| Text | `text-wrap: balance` on headings, `pretty` on paragraphs; split-flap/scramble effects keep a plain-text copy for screen readers |
| Back to top | themed (pampam: a record with a scroll-progress ring) |
| Favicons and OG image | brand-made (`icon.svg`, `apple-icon`, `opengraph-image`), never the framework default |
| Sound | music only, never autoplay, never UI sound effects; the player lives in the layout so it survives navigation |

## 9. The dev components page (every project, web)

A gallery of the whole design system with real content, reachable only in
development. It is the visual test bed and the living reference for the
brand kit: if it isn't on this page, it isn't part of the system.

Sections, in this order (bread-hope-life is the model):

1. **Colour**: every token as a swatch with name, hex and where it's used;
   `-strong` variants with their contrast ratio.
2. **Typography**: display/text/accent faces named, every size token
   (`text-display` → body) with real headlines, lead, body, inline link.
3. **Brand kit**: selection colour (a paragraph to highlight), focus rings
   on light and dark tones, the scrollbar (a short scroll area), every
   cursor mode (`data-cursor` targets to hover), form `accent-color`.
4. **Buttons and badges**: every variant × size × state (hover, loading,
   disabled).
5. **Icons and marks**, then **cards**, **forms**, **overlays** (dialog,
   video, accordion), **carousels**, **marquee**, **counters**.
6. **Motion**: Reveal, Stagger, Parallax, and the motion tokens (eases,
   durations) shown side by side.
7. **Rich text** from the CMS.

```ts
// src/lib/site.ts
/** Dev-only routes (/dev/*). Never served in production unless explicitly enabled for a preview deploy. */
export const showDevRoutes =
  process.env.NODE_ENV !== "production" || process.env.SHOW_DEV_ROUTES === "1";
```

```tsx
// src/app/(site)/dev/components/page.tsx
import { notFound } from "next/navigation";
import { showDevRoutes } from "@/lib/site";

export const metadata: Metadata = {
  title: "Components",
  robots: { index: false, follow: false },
};

export default async function DevComponentsPage() {
  if (!showDevRoutes) notFound();
  const [programmes, testimonials] = await Promise.all([getProgrammes(), getTestimonials()]);

  return (
    <PageTransition>
      <Section id="colours" tone="paper">
        <SectionHeading eyebrow="Tokens" title="Colours" intro="Brand palette and where each colour is used." />
        <SwatchGrid swatches={SWATCHES} />
      </Section>
      {/* typography, brand kit (selection, focus, scrollbar, cursor modes),
          buttons (every variant × size), badges, icons, cards, forms,
          dialogs, carousels, marquee, Reveal/Stagger/Parallax, rich text … */}
    </PageTransition>
  );
}
```

- Every new component is added to the page in the same change.
- Show every variant, size and state (loading, disabled, error, empty), on
  each section tone (light/dark backgrounds).
- Use real seeded content, not lorem ipsum, so wrapping and lengths are real.
- `SHOW_DEV_ROUTES=1` only on preview deployments, never production.
- TanStack: same page at `routes/dev/components.tsx` with
  `beforeLoad: () => { if (!showDevRoutes) throw notFound(); }`.
- Mobile equivalent: an `app/dev/components.tsx` screen reachable only when
  `__DEV__` (redirect away otherwise).

## 10. Guards (non-negotiable)

- **Reduced motion:** a global kill-switch stylesheet imported **last**
  (`animation-duration` / `transition-duration` ≈ 0, `scroll-behavior: auto`),
  `MotionConfig reducedMotion="user"`, `useReducedMotion()` in JS effects,
  view transitions at 0.
- **Input type:** cursor, magnetic and scrollbar effects only for
  `(any-hover: hover) and (any-pointer: fine)`, checked again per event with
  `pointerType === "mouse"`. Touch users get the normal page.
- **Forced colours** (`forced-colors: active`): turn custom cursor and
  scrollbar off.
- **Hydration:** pre-paint state via inline script + `suppressHydrationWarning`;
  `useSyncExternalStore` hooks whose server snapshot is the finished state.
- **Performance:** animate only `transform` and `opacity`; `will-change` only
  on things that move constantly; lazy-load heavy media (YouTube on click);
  images in AVIF/WebP. Run Lighthouse and keep LCP fast.
- **Accessibility:** skip link, visible focus rings that adapt on dark
  sections (`[data-tone="dark"]`), decorative layers `aria-hidden`.
  Playwright + axe checks on the main pages and the dev components page.
- Each effect component starts with a short JSDoc saying why it exists and
  what it does for keyboard, touch and reduced-motion users.
