import { describe, expect, it } from "vitest";
import { listsAge, orderedPackages, waitingSummary } from "./server-updates-format";

describe("server updates", () => {
  it("says how many wait and how many are security fixes", () => {
    expect(waitingSummary({ packages: [], security: [] })).toBe("Every installed package is up to date.");
    expect(waitingSummary({ packages: ["htop"], security: [] })).toBe("1 update is waiting.");
    expect(waitingSummary({ packages: ["a", "b", "c"], security: ["a"] })).toBe("3 updates are waiting, 1 of them a security fix.");
    expect(waitingSummary({ packages: ["a", "b"], security: ["a", "b"] })).toBe("2 updates are waiting, all security fixes.");
  });

  it("says how fresh the lists are", () => {
    expect(listsAge({ packages: [], security: [] })).toMatch(/never/);
    expect(listsAge({ packages: [], security: [], listsAgeSeconds: 120 })).toMatch(/less than an hour/);
    expect(listsAge({ packages: [], security: [], listsAgeSeconds: 3 * 3600 })).toBe("Package lists refreshed 3 hours ago.");
    expect(listsAge({ packages: [], security: [], listsAgeSeconds: 5 * 86400 })).toBe("Package lists refreshed 5 days ago.");
  });

  it("lists security fixes first", () => {
    expect(orderedPackages({ packages: ["zlib1g", "htop", "openssl"], security: ["zlib1g", "openssl"] }).map((p) => p.name)).toEqual([
      "openssl",
      "zlib1g",
      "htop",
    ]);
  });
});
