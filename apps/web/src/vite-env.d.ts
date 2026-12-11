/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" shows /dev/* routes in a preview build. Never set in production. */
  readonly VITE_SHOW_DEV_ROUTES?: string;
}
