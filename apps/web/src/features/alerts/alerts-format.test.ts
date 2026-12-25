import { describe, expect, it } from "vitest";
import type { AlertChannel } from "./alerts-contracts";
import { describeChannel, describeRule, looksLikeEmail, numberError, splitRecipients } from "./alerts-format";

describe("describeRule", () => {
  it("reads as a sentence for each kind", () => {
    expect(describeRule({ kind: "disk", threshold: 90, durationMinutes: null, target: "" })).toBe("Any disk above 90% full");
    expect(describeRule({ kind: "disk", threshold: 85, durationMinutes: null, target: "/srv" })).toBe("Disk /srv above 85% full");
    expect(describeRule({ kind: "cpu", threshold: 80, durationMinutes: 5, target: "" })).toBe("CPU above 80% for 5 min");
    expect(describeRule({ kind: "unit_failed", threshold: null, durationMinutes: null, target: "nginx" })).toBe("The service nginx fails");
  });
});

describe("describeChannel", () => {
  it("never needs the secret", () => {
    const webhook: AlertChannel = { id: "1", kind: "webhook", name: "Slack", enabled: true, settings: {}, secretSet: true, hint: "hooks.slack.com" };
    expect(describeChannel(webhook)).toBe("POST to hooks.slack.com");
    const email: AlertChannel = {
      id: "2",
      kind: "email",
      name: "Mail",
      enabled: true,
      settings: { host: "smtp.example.com", port: 587, security: "starttls", username: "", from: "panel@example.com", to: ["me@example.com"] },
      secretSet: false,
      hint: "",
    };
    expect(describeChannel(email)).toBe("To me@example.com via smtp.example.com:587");
  });
});

describe("form helpers", () => {
  it("checks numbers and splits recipients", () => {
    expect(numberError("90", 1, 99)).toBeUndefined();
    expect(numberError("100", 1, 99)).toBe("A whole number from 1 to 99.");
    expect(numberError("", 1, 99)).toBe("Required.");
    expect(splitRecipients("a@x.com, b@y.com  c@z.com,")).toEqual(["a@x.com", "b@y.com", "c@z.com"]);
    expect(looksLikeEmail("a@x.com")).toBe(true);
    expect(looksLikeEmail("not-an-email")).toBe(false);
  });
});
