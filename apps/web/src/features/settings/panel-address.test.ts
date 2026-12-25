import { describe, expect, it } from "vitest";
import { panelSite } from "./panel-address";

const site = (upstream: "port" | "panel", domain: string) => ({
  file: `/etc/nginx/sites-available/${domain}.conf`,
  names: [domain],
  managed: true,
  enabled: true,
  settings: { domain, www: false, upstream, https: true, websocket: true, maxUploadMb: 16, enabled: true, compress: false, basePath: "/p-7f3a9c" },
});

describe("panelSite", () => {
  it("finds the panel's own site among the others", () => {
    const list = { nginx: "sites-enabled" as const, sites: [site("port", "app.example.com"), site("panel", "panel.example.com")] };
    expect(panelSite(list)).toMatchObject({ domain: "panel.example.com", url: "https://panel.example.com/p-7f3a9c/", enabled: true });
  });
  it("is undefined without one", () => {
    expect(panelSite({ nginx: "sites-enabled", sites: [site("port", "app.example.com")] })).toBeUndefined();
    expect(panelSite(undefined)).toBeUndefined();
  });
});
