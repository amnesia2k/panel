import { describe, expect, it } from "vitest";
import { generatePassword, PASSWORD_MIN, passwordStrength } from "./password";

describe("generatePassword", () => {
  it("makes 20 characters from the unambiguous alphabet", () => {
    const password = generatePassword();
    expect(password).toMatch(/^[a-km-zA-HJ-NP-Z2-9]{20}$/);
    expect(generatePassword()).not.toBe(password);
  });

  it("redraws bytes that would bias the result", () => {
    let call = 0;
    // First draw: all 255 (above the cut-off), then all 0.
    const random = (bytes: Uint8Array) => bytes.fill(call++ === 0 ? 255 : 0);
    expect(generatePassword(random)).toBe("a".repeat(20));
  });
});

describe("passwordStrength", () => {
  it("rates by length and variety", () => {
    expect(passwordStrength("short")).toBe("too-short");
    expect(passwordStrength("a".repeat(PASSWORD_MIN))).toBe("weak");
    expect(passwordStrength("1234567890abc")).toBe("weak");
    expect(passwordStrength("lowercaseonly")).toBe("weak");
    expect(passwordStrength("Mixed-case-12")).toBe("fair");
    expect(passwordStrength("correct horse battery staple")).toBe("strong");
  });
});
