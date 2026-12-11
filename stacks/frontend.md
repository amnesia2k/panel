# Web frontend (shared rules)

Applies to every web app: Next.js, TanStack Start/Router, React + Vite.
Reference: the Vocintervue apps. **`vocintervue-admin` is the cleanest model**;
`vocintervue-client` is the richest; `vocintervue-frontend` is the reference
for public, SEO-heavy server-rendered pages.

## 1. Layout

```
src/
  app/ or routes/          routing only (framework-specific, see nextjs.md / tanstack.md)
  features/<domain>/       vertical slices: everything about one domain
  components/              cross-feature UI only
    ui/                    primitives: Modal, ConfirmDialog, Select, Fields, FieldError,
                           StatusBadge, StatePanels (Empty/Error/Loading), Panel
    layout/  auth/  status/  tables/  filters/
  lib/
    api/                   clients.ts, contracts.ts, result.ts, request.ts,
                           error-policy.ts, describe-error.ts
    query-client.ts        createAppQueryClient()
    routes.ts              `routes` const + route builders
    site.ts                SITE const + metadata helpers
    dates/ ids/ dom/ …     small single-purpose helpers
  data/                    static options, nav, marketing copy
  assets/
```

No top-level `hooks/ services/ stores/ types/ utils/`: that code belongs to a
feature or to `lib/`. No barrels. Always import with `@/`.

## 2. A feature slice

```
features/users/
  users-api.ts          plain async functions; each validates its response with zod
  users-contracts.ts    zod response schemas + `z.infer` types + `as const` enums
  users-keys.ts         hierarchical query-key factory
  users-hooks.ts        useQuery / useMutation wrappers
  users-filters.ts      URL search-param parsing + defaults (list pages)
  users-errors.ts       API code → copy (when the domain has its own codes)
  schemas/
    moderation.schema.ts   form schema: `moderationSchema` + `type ModerationFields`
  components/
    users-list.tsx        export function UsersList
    user-details.tsx      export function UserDetails
```

Every file is kebab-case, components included (CODEBASE.md › Naming). The
primitives listed under `components/ui/` above live in `modal.tsx`,
`confirm-dialog.tsx`, `state-panels.tsx` and so on.

Other role suffixes when needed: `-format.ts`, `-labels.ts`, `-cache.ts`
(setQueryData helpers), `-storage.ts`, `-limits.ts`, `use-<thing>.ts`.

## 3. Components

```tsx
interface UserCardProps {
  user: UserSummary;
  onSuspend: (userId: number) => void;
  isPending?: boolean;
}

/** One user in the admin list, with the suspend action. */
export function UserCard({ user, onSuspend, isPending = false }: UserCardProps) {
  if (user.status === "deleted") return null;

  return (
    <Panel>
      <h3 className="text-base font-semibold">{user.name}</h3>
      <StatusBadge tone={USER_STATUS_TONE[user.status]}>{USER_STATUS_LABEL[user.status]}</StatusBadge>
      <button type="button" className="dash-button" aria-busy={isPending} disabled={isPending}
        onClick={() => onSuspend(user.id)}>
        {isPending ? "Suspending…" : "Suspend"}
      </button>
    </Panel>
  );
}
```

- `export function Name()` declarations, **named exports** (default exports
  only where the framework requires them).
- Props: `interface <Name>Props` above the component, destructured with
  defaults. Extend native props with `ComponentProps<"button">` and spread
  `...props`.
- Data flows down through props, events flow up through callbacks
  (`onSuspend`). Lift state only as high as it's shared.
- Pages/routes are thin: metadata + one feature component.
- Small private sub-components may live in the same file. Split a component
  when it passes ~250 lines or does two jobs; move non-UI logic to a sibling
  `.ts` module.
- Variants are typed maps, not cva:
  `const VARIANT_CLASS: Record<ButtonVariant, string> = { primary: "…", secondary: "…" }`.
- Labels and tones for enums are `Record<Enum, string>` maps in
  `<domain>-labels.ts`. Colour is never the only signal.
- With the React Compiler on: no manual `useMemo` / `useCallback`.

### Accessibility (non-negotiable)

- Every field: a `<label>`, `aria-invalid`, `aria-describedby` → `<FieldError id message />`.
- `role="alert"` on error panels, `role="status"` on loaders, `aria-busy` and a
  pending label on buttons ("Saving…").
- Focus trap + Escape in modals; restore focus on close.
- Respect `prefers-reduced-motion`. Visible focus rings.

## 4. Data layer

```
component → <domain>-hooks.ts → <domain>-api.ts → lib/api/clients.ts → /api/v1/* → API
```

- **Two axios instances** from a factory: `publicApi` (no auth) and `api`
  (Bearer from the in-memory token store + one shared refresh for all
  concurrent 401s; only `code === 1001` triggers refresh; only a 401/403 from
  the refresh ends the session).
- **Every response is parsed with zod** (`apiSuccessSchema(dataSchema)`), lenient
  where the backend may add fields (`.passthrough()`), with a comment why.
- `executeApiRequest()` returns `ApiResult<T>`; `requestData(request, schema)`
  unwraps it or throws `ApiRequestError` (with `ApiFailure`) / `ApiContractError`.
  One `lib/api/request.ts`, never copy-pasted per feature.

```ts
// features/users/users-api.ts
import "client-only";
export function getUser(userId: number): Promise<UserDetail> {
  return requestData(api.get<unknown>(`/admin/users/${userId}`), userDetailResponseSchema);
}
```

```ts
// features/users/users-keys.ts
export const userKeys = {
  all: ["users"] as const,
  lists: () => [...userKeys.all, "list"] as const,
  list: (filters: UsersFilters, cursor: string | null) => [...userKeys.lists(), filters, cursor] as const,
  detail: (userId: number) => [...userKeys.all, "detail", userId] as const,
};
```

```ts
// features/users/users-hooks.ts
"use client";
export function useUser(userId: number) {
  return useQuery({
    queryKey: userKeys.detail(userId),
    queryFn: ({ signal }) => getUser(userId, signal),
    enabled: useHasAccessToken(),
  });
}

export function useSuspendUser() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: [...userKeys.all, "suspend"],
    mutationFn: suspendUser,
    onSuccess: (user) => {
      queryClient.setQueryData(userKeys.detail(user.id), user);
      void queryClient.invalidateQueries({ queryKey: userKeys.lists() });
    },
  });
}
```

- Hooks are named for what they return (`useUsers`, `useSuspendUser`).
- **Never optimistic** for writes that matter: the UI changes when the server
  has committed.
- Query client defaults: retry once only for 0/408/429/5xx, never for
  contract errors; `staleTime: 30_000`; `refetchOnWindowFocus: false`;
  mutations `retry: false`.
- Errors: `describeError(error)` / `getAuthErrorPolicy(failure)` map codes to
  copy; forms `setError` per field and `toast.error` the rest (sonner,
  stable ids for dedupe).
- Realtime: socket.io, push-only, zod-validated events that patch or
  invalidate the cache; polling fallback.

## 5. State

- Server state: TanStack Query. URL state: search params (lists and filters
  live in the URL so views survive refresh and can be shared). Local UI:
  `useState`.
- Tiny module-level stores with `subscribe/get` read through
  `useSyncExternalStore` (access token, connection status). Context only for
  things like a realtime connection.
- Add zustand only for genuinely global client state with no server source.

## 6. Forms

- react-hook-form + zod + `@hookform/resolvers/zod`.
- Schema in `features/<d>/schemas/<form>.schema.ts`:
  `export const signInSchema = z.object({...}); export type SignInFields = z.infer<typeof signInSchema>;`
- Limits come from feature constants; messages are user-facing sentences.
- `<form noValidate onSubmit={handleSubmit(onSubmit)}>`, `await mutateAsync()`
  in try/catch, server field errors through `setError(field, { type: "server", message }, { shouldFocus: true })`.

## 7. Auth on the web

- Access token in memory only. Refresh is an HttpOnly cookie the browser never
  reads. Session restored once per load (`refresh` then `/auth/me`).
- A non-secret marker cookie lets the edge redirect page loads; client
  boundary components (`ProtectedBoundary`, `GuestOnlyBoundary`) guard route
  groups. These are UX guards only; the API authorizes every request.
- On expiry: clear **all** queries, toast once, redirect to sign-in with a
  validated `?next=`.

## 8. Styling

- Tailwind v4. Brand tokens in `:root` + `@theme inline`
  (`--color-background`, `--font-sans: var(--font-inter), …`).
- Use tokens and semantic component classes (`dash-panel`, `dash-button`,
  `dash-field`) for repeated patterns. **No hard-coded hex in className**;
  add a token instead.
- Fonts are a brand choice, never a default: a creative display face plus a
  calm text face, self-hosted through the framework's font loader
  (personalization.md §8.1). Inter is fine as the *text* face of a dashboard.
  `lucide-react` icons. `motion` for animation, always reduced-motion aware.
- **Every web app, dashboards included, gets the brand kit**: brand
  `::selection` colour, brand focus ring (flipped on dark sections), themed
  scrollbars, `accent-color` on forms (personalization.md §8).
- Light-only unless the product needs dark mode; if it does, define both
  palettes as tokens from day one.
- Public/brand sites also get the crafted layer (custom cursor, custom page
  scrollbar, reveals, transitions, intro): [personalization.md](personalization.md).
- **Every web app has a dev-only `/dev/components` gallery** showing the
  whole design system (colours, type, brand kit, every component and state)
  with real content, gated by `showDevRoutes` +
  `notFound()` + noindex (personalization.md §9).

## 9. Copy, SEO, misc

- British English, sentence case, plain and friendly.
- Every public page has a title/description; signed-in areas are `noindex`.
- `components/status/` (offline / server-down overlay) is shared by copy across apps.
- Tests: Vitest for pure modules and contracts (`*.test.ts` next to the code).
