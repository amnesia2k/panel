import { describe, expect, it } from "vitest";
import { loginSchema } from "./login.schema";

describe("loginSchema", () => {
  it("accepts a Linux username and trims it", () => {
    const parsed = loginSchema.parse({ username: " deploy ", password: "pw", claimToken: "" });
    expect(parsed.username).toBe("deploy");
  });

  it("rejects names the server would never accept", () => {
    expect(loginSchema.safeParse({ username: "Root;rm", password: "pw", claimToken: "" }).success).toBe(false);
  });

  it("requires a password", () => {
    expect(loginSchema.safeParse({ username: "deploy", password: "", claimToken: "" }).success).toBe(false);
  });
});
