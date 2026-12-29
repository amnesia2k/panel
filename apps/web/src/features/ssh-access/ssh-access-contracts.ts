import { z } from "zod";

/** Mirrors packages/protocol (rpc.schema.json): the ssh.* reads, checked at the edge. */
export const SSH_PASSWORD_CHOICES = ["default", "allowed", "not-allowed"] as const;
export type SshPasswordChoice = (typeof SSH_PASSWORD_CHOICES)[number];

export const sshKeySchema = z.object({
  type: z.string(),
  comment: z.string(),
  fingerprint: z.string(),
  options: z.string(),
  addedByPanel: z.boolean(),
  lastUsedAt: z.string().optional(),
  lastUsedFrom: z.string().optional(),
});
export type SshKey = z.infer<typeof sshKeySchema>;

export const sshKeysSchema = z.object({ user: z.string(), path: z.string(), keys: z.array(sshKeySchema) });
export type SshKeys = z.infer<typeof sshKeysSchema>;

export const sshAccountSchema = z.object({
  user: z.string(),
  admin: z.boolean(),
  choice: z.enum(SSH_PASSWORD_CHOICES),
  passwordLogin: z.boolean(),
  otherRule: z.string().optional(),
  passwordUsable: z.boolean(),
  keys: z.number(),
});
export type SshAccount = z.infer<typeof sshAccountSchema>;

export const sshAccessSchema = z.object({
  installed: z.boolean(),
  serverDefault: z.boolean(),
  ports: z.array(z.number()),
  hostKeys: z.array(z.object({ type: z.string(), fingerprint: z.string() })),
  dependsOnAddress: z.boolean(),
  accounts: z.array(sshAccountSchema),
});
export type SshAccess = z.infer<typeof sshAccessSchema>;

export const loginCheckSchema = z.object({ found: z.boolean(), at: z.string().optional(), from: z.string().optional() });
export type LoginCheck = z.infer<typeof loginCheckSchema>;
