import type { FirewallRule } from "./firewall-contracts";

/** Deleting this rule would leave nothing letting SSH in (the helper refuses it too). */
export function isLastSSHRule(rules: readonly FirewallRule[], rule: FirewallRule): boolean {
  if (!rule.ssh) return false;
  return !rules.some((other) => other.number !== rule.number && other.v6 === rule.v6 && other.ssh);
}

/** "22/tcp (v6)" → "22/tcp", with IPv6 shown as its own tag. */
export function ruleTarget(rule: FirewallRule): string {
  return rule.to.replace(" (v6)", "");
}

/** "Anywhere (v6)" → "Anywhere". */
export function ruleSource(rule: FirewallRule): string {
  return rule.from.replace(" (v6)", "");
}

/** Accepts an IPv4/IPv6 address or a CIDR range, roughly: the helper checks exactly. */
export function looksLikeSource(text: string): boolean {
  return /^[0-9a-fA-F:.]+(\/\d{1,3})?$/.test(text.trim());
}
