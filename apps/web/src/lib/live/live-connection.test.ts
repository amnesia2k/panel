import { describe, expect, it, vi } from "vitest";
import { liveSocketUrl, reconnectDelay } from "./live-connection";

// The API client reads <base href> when it loads, and these tests have no DOM.
vi.mock("@/lib/api/clients", () => ({ notifySessionExpired: vi.fn() }));

describe("liveSocketUrl", () => {
  it("uses wss on https, under the install's base path", () => {
    expect(liveSocketUrl({ protocol: "https:", host: "203.0.113.5:8443" }, "/p-abc123")).toBe(
      "wss://203.0.113.5:8443/p-abc123/api/v1/live",
    );
  });

  it("uses ws on plain http (the dev server)", () => {
    expect(liveSocketUrl({ protocol: "http:", host: "localhost:5173" }, "")).toBe("ws://localhost:5173/api/v1/live");
  });
});

describe("reconnectDelay", () => {
  it("doubles from 1 s and stops at 30 s", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 20].map(reconnectDelay)).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
  });
});
