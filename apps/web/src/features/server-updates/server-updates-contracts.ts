import { z } from "zod";

/** GET /system/updates: what `apt upgrade` would install, from the lists already on the server. */
export const serverUpdatesSchema = z.object({
  packages: z.array(z.string()),
  /** The ones among packages with a security fix. */
  security: z.array(z.string()),
  /** How long ago the package lists were refreshed; absent when there are none. */
  listsAgeSeconds: z.number().optional(),
});
export type ServerUpdates = z.infer<typeof serverUpdatesSchema>;
