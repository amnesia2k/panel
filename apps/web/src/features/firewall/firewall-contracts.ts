import { z } from "zod";

export const firewallRuleSchema = z.object({
  number: z.number(),
  to: z.string(),
  action: z.string(),
  from: z.string(),
  v6: z.boolean(),
  ssh: z.boolean().optional(),
});
export type FirewallRule = z.infer<typeof firewallRuleSchema>;

export const firewallSchema = z.object({
  installed: z.boolean(),
  active: z.boolean(),
  rules: z.array(firewallRuleSchema),
  sshPorts: z.array(z.number()),
});
export type FirewallState = z.infer<typeof firewallSchema>;

export const firewallChangeSchema = z.object({ rules: z.array(firewallRuleSchema) });

export interface NewRule {
  action: "allow" | "deny" | "limit";
  port: number;
  proto: "tcp" | "udp" | "any";
  from?: string;
}
