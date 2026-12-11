import { z } from "zod";
import { ROLES } from "./auth-constants";

export const loginStatusSchema = z.object({ claimed: z.boolean() });
export type LoginStatus = z.infer<typeof loginStatusSchema>;

/** What login returns. */
export const sessionViewSchema = z.object({
  user: z.string(),
  role: z.enum(ROLES),
  expiresAt: z.iso.datetime({ offset: true }),
  csrfToken: z.string().min(1),
});
export type SessionView = z.infer<typeof sessionViewSchema>;

/** GET /auth/session adds when the password was last checked. */
export const currentSessionSchema = sessionViewSchema.extend({
  lastAuthAt: z.iso.datetime({ offset: true }),
});
export type CurrentSession = z.infer<typeof currentSessionSchema>;
