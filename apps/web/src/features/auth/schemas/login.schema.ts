import { z } from "zod";
import { CLAIM_TOKEN_MAX_LENGTH, PASSWORD_MAX_LENGTH, TOTP_CODE_MAX_LENGTH, USERNAME_MAX_LENGTH, USERNAME_PATTERN } from "../auth-constants";

export const loginSchema = z.object({
  username: z
    .string()
    .trim()
    .min(1, "Enter your server username.")
    .max(USERNAME_MAX_LENGTH, "That username is too long.")
    .regex(USERNAME_PATTERN, "Use your Linux username, for example deploy."),
  password: z.string().min(1, "Enter your password.").max(PASSWORD_MAX_LENGTH, "That password is too long."),
  claimToken: z.string().trim().max(CLAIM_TOKEN_MAX_LENGTH, "That claim token is too long."),
  totpCode: z.string().trim().max(TOTP_CODE_MAX_LENGTH, "That code is too long.").optional(),
});

export type LoginFields = z.infer<typeof loginSchema>;
