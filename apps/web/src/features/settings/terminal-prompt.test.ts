import { describe, expect, it } from "vitest";
import { promptSegments, shortHost } from "./terminal-prompt";

const sample = { user: "alice", host: "web-1", dir: "~/shop", branch: "main" };
const text = (style: string) => promptSegments(style, sample)?.map((s) => s.text).join("");

describe("prompt preview", () => {
  it("draws each style as bash will", () => {
    expect(text("simple")).toBe("alice@web-1:~/shop$ ");
    expect(text("minimal")).toBe("~/shop $ ");
    expect(text("informative")).toBe("alice@web-1:~/shop (main)$ ");
  });

  it("writes nothing for keep, and leaves the branch out outside a checkout", () => {
    expect(promptSegments("keep", sample)).toBeUndefined();
    expect(promptSegments("informative", { ...sample, branch: undefined })?.some((s) => s.tone === "branch")).toBe(false);
  });

  it("shows the host name up to its first dot", () => {
    expect(shortHost("web-1.example.com")).toBe("web-1");
    expect(shortHost("")).toBe("server");
    expect(shortHost(undefined)).toBe("server");
  });
});
