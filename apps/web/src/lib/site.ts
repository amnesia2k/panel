/** Product-wide constants. */
export const SITE = Object.freeze({
  name: "Panel",
  tagline: "Your server, set up and watched from the browser.",
});

/**
 * Dev-only routes (/dev/*). Never served in production unless explicitly
 * enabled for a preview build with VITE_SHOW_DEV_ROUTES=1.
 */
export const showDevRoutes = import.meta.env.DEV || import.meta.env.VITE_SHOW_DEV_ROUTES === "1";
