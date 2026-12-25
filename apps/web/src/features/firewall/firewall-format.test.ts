import { describe, expect, it } from "vitest";
import type { FirewallRule } from "./firewall-contracts";
import { isLastSSHRule, looksLikeSource, ruleSource, ruleTarget } from "./firewall-format";

const rule = (over: Partial<FirewallRule>): FirewallRule => ({ number: 1, to: "22/tcp", action: "ALLOW IN", from: "Anywhere", v6: false, ...over });

describe("isLastSSHRule", () => {
  const rules = [rule({ number: 1, ssh: true }), rule({ number: 2, to: "80/tcp" }), rule({ number: 3, to: "22/tcp (v6)", from: "Anywhere (v6)", v6: true, ssh: true })];

  it("protects the last SSH rule of each IP version", () => {
    expect(isLastSSHRule(rules, rules[0]!)).toBe(true);
    expect(isLastSSHRule(rules, rules[2]!)).toBe(true);
    expect(isLastSSHRule(rules, rules[1]!)).toBe(false);
    expect(isLastSSHRule([...rules, rule({ number: 4, to: "OpenSSH", ssh: true })], rules[0]!)).toBe(false);
  });
});

describe("labels", () => {
  it("drops the (v6) marks", () => {
    expect(ruleTarget(rule({ to: "22/tcp (v6)" }))).toBe("22/tcp");
    expect(ruleSource(rule({ from: "Anywhere (v6)" }))).toBe("Anywhere");
  });

  it("roughly checks a source", () => {
    expect(looksLikeSource("203.0.113.0/24")).toBe(true);
    expect(looksLikeSource("2001:db8::1")).toBe(true);
    expect(looksLikeSource("my office")).toBe(false);
  });
});
