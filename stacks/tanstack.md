# TanStack Start / Router (and React + Vite)

Read [frontend.md](frontend.md) first.

> **No reference project yet.** None of the current codebases use TanStack
> Router or Start (they use TanStack **Query**). This guide maps the proven
> Next.js pattern onto TanStack's file routing. Update it from the first real
> project and note what changed.

## 1. Setup

- Vite + `@tanstack/react-router` (SPA) or `@tanstack/react-start` (SSR).
- `@tanstack/router-plugin/vite` for file-based routes (generates
  `routeTree.gen.ts`; never edit it, commit it).
- Tailwind v4 through `@tailwindcss/vite` in `vite.config.ts`. **No
  `postcss.config.*`.**
- `@/*` → `./src/*` in `tsconfig.json` and `vite.config.ts`.
- bun; scripts `dev`, `build`, `preview`, `lint`, `type-check` (`tsc --noEmit`), `test` (`vitest run`).

```ts
// vite.config.ts
export default defineConfig({
  plugins: [tanstackRouter({ target: "react", autoCodeSplitting: true }), react(), tailwindcss()],
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
});
```

## 2. Layout

Same as frontend.md, with `src/routes/` instead of `src/app/`:

```
src/
  main.tsx              createRouter({ routeTree, context: { queryClient, auth } })
  router.tsx            (Start) router factory
  routes/
    __root.tsx          <html>/shell, providers, <Outlet/>, error + not-found components
    _guest.tsx          pathless layout: guest-only beforeLoad
    _guest/sign-in.tsx
    _app.tsx            pathless layout: protected beforeLoad + dashboard shell
    _app/index.tsx
    _app/users/index.tsx
    _app/users/$userId.tsx
  features/  components/  lib/      exactly as in frontend.md
```

Route files are kebab-case (`forgot-password.tsx`), params use `$param`,
pathless layout groups start with `_` (the equivalent of Next's `(group)`).

## 3. Routes stay thin

```tsx
// src/routes/_app/users/$userId.tsx
export const Route = createFileRoute("/_app/users/$userId")({
  params: { parse: (p) => ({ userId: Number(p.userId) }) },
  loader: ({ context, params }) =>
    context.queryClient.ensureQueryData(userQueryOptions(params.userId)),
  head: () => ({ meta: [{ title: "User | Admin" }] }),
  component: UserDetailsRoute,
});

function UserDetailsRoute() {
  const { userId } = Route.useParams();
  return <UserDetails userId={userId} />;
}
```

- The route parses params/search, preloads data, sets the head, and renders
  one feature component.
- Search params are validated with zod (`validateSearch`) and are the source
  of truth for list filters.
- Put query options next to the hooks so loaders and components share them:

```ts
// features/users/users-hooks.ts
export const userQueryOptions = (userId: number) =>
  queryOptions({ queryKey: userKeys.detail(userId), queryFn: ({ signal }) => getUser(userId, signal) });

export function useUser(userId: number) {
  return useSuspenseQuery(userQueryOptions(userId));
}
```

## 4. Auth

```tsx
// src/routes/_app.tsx
export const Route = createFileRoute("/_app")({
  beforeLoad: async ({ context, location }) => {
    const session = await context.auth.ensureSession(); // refresh once, then /auth/me
    if (!session) throw redirect({ to: "/sign-in", search: { next: location.href } });
    return { session };
  },
  component: DashboardShell,
});
```

Same token model as Next: access token in memory, refresh as an HttpOnly
cookie, single-flight refresh in `lib/api/clients.ts`.

## 5. API origin

- **SPA (Router only)**: there's no server to proxy through. Serve the app and
  the API from the same site (Nginx: `/` → static, `/api/` → API) so the
  refresh cookie stays first-party, or configure the API's cookie and CORS for
  the app's origin. `VITE_API_URL` is public; never put secrets in `VITE_*`.
- **Start**: add a server route that proxies `/api/v1/*` to a server-only
  `API_BASE_URL`, exactly like the Next.js BFF.

## 6. Everything else

Components, data layer, forms, styling, accessibility and copy: frontend.md,
unchanged.
