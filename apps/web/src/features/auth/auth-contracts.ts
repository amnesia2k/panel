import { z } from "zod";
import { ROLES } from "./auth-constants";

export const loginStatusSchema = z.object({
  claimed: z.boolean(),
  /** A fresh server with no admin besides root: root may log in, only to create one. */
  setupMode: z.boolean(),
});
export type LoginStatus = z.infer<typeof loginStatusSchema>;

/** What login returns. */
export const sessionViewSchema = z.object({
  user: z.string(),
  role: z.enum(ROLES),
  expiresAt: z.iso.datetime({ offset: true }),
  csrfToken: z.string().min(1),
  /** Root's setup-mode session: it can only create the admin user. */
  setupOnly: z.boolean(),
});
export type SessionView = z.infer<typeof sessionViewSchema>;

/** GET /auth/session adds when the password was last checked. */
export const currentSessionSchema = sessionViewSchema.extend({
  lastAuthAt: z.iso.datetime({ offset: true }),
});
export type CurrentSession = z.infer<typeof currentSessionSchema>;
