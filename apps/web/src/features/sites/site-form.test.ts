import { describe, expect, it } from "vitest";
import { adoptStart, configBody, daysLeft, defaultFileName, isSiteFieldHidden, plannedConfig, siteInputs } from "./site-form";

describe("site form", () => {
  it("turns stored settings into the recipe's inputs", () => {
    const inputs = siteInputs({ domain: "a.example.com", www: true, upstream: "folder", https: true, websocket: false, maxUploadMb: 50, enabled: true, compress: false });
    expect(inputs).toMatchObject({ domain: "a.example.com", upstream: "folder", port: 3000, address: "", max_upload: 50, staging: false, compress: false });
  });

  it("hides fields the chosen kind doesn't use", () => {
    expect(isSiteFieldHidden("port", { upstream: "address" })).toBe(true);
    expect(isSiteFieldHidden("address", { upstream: "address" })).toBe(false);
    expect(isSiteFieldHidden("websocket", { upstream: "folder" })).toBe(true);
    expect(isSiteFieldHidden("staging", { https: false })).toBe(true);
    expect(isSiteFieldHidden("domain", {})).toBe(false);
  });

  it("counts whole days left", () => {
    expect(daysLeft("2026-12-31T00:00:00Z", Date.parse("2026-12-23T12:00:00Z"))).toBe(7);
  });

  it("asks for the login password only with a login, and shows Replace only when adopting", () => {
    expect(isSiteFieldHidden("auth_password", { auth_user: "" })).toBe(true);
    expect(isSiteFieldHidden("auth_password", { auth_user: "team" })).toBe(false);
    expect(isSiteFieldHidden("replace_existing", { replace_existing: false })).toBe(true);
    expect(isSiteFieldHidden("replace_existing", { replace_existing: true })).toBe(false);
  });

  it("never sends a stored login password back", () => {
    const inputs = siteInputs({ domain: "a.example.com", www: false, upstream: "port", port: 3000, https: true, websocket: true, maxUploadMb: 10, enabled: true, compress: true, authUser: "team", aliases: ["a.example.org"] });
    expect(inputs).toMatchObject({ auth_user: "team", auth_password: "", aliases: "a.example.org", replace_existing: false });
  });

  it("fills Adopt from the other site's names and port", () => {
    const entry = { file: "/etc/nginx/sites-available/shop", names: ["www.shop.com", "shop.com", "shop.net", "_"], managed: false, enabled: true, proxyPort: 4000 };
    expect(adoptStart(entry)).toEqual({ domain: "shop.com", www: true, aliases: "shop.net", port: 4000 });
    expect(adoptStart({ ...entry, names: ["_"] })).toBeUndefined();
  });

  it("names a new site's file after the domain's first label", () => {
    expect(defaultFileName("api.bridgepay.com.ng")).toBe("api");
    expect(defaultFileName("example.com")).toBe("example");
    expect(defaultFileName("")).toBe("");
  });

  it("sends a hand-written configuration back, and only that", () => {
    const base = { domain: "a.example.com", www: false, upstream: "port" as const, port: 3000, https: true, websocket: true, maxUploadMb: 10, enabled: true, compress: true, file: "a" };
    expect(siteInputs({ ...base, custom: true }, "server {}")).toMatchObject({ file_name: "a", custom_config: "server {}" });
    expect(siteInputs(base, "server {}")).toMatchObject({ custom_config: "" });
    expect(isSiteFieldHidden("custom_config", {})).toBe(true);
  });

  it("takes the configuration to edit from the plan's last vhost write, without the panel's header", () => {
    const header = '# Managed by Panel (recipe "site"). Edits here may be replaced.\n# panel-site: {"domain":"a.example.com"}\n\n';
    const plan = {
      id: "site",
      state: "todo" as const,
      unchanged: [],
      inputErrors: [],
      planHash: "h",
      changes: [
        { kind: "file.write", summary: "first", content: `${header}server { listen 80; }\n` },
        { kind: "certbot.cert", summary: "cert" },
        { kind: "file.write", summary: "final", content: `${header}server { listen 443 ssl; }\n` },
        { kind: "file.write", summary: "hook", content: "#!/bin/sh\nnginx -t\n" },
      ],
    };
    expect(plannedConfig(plan)).toBe("server { listen 443 ssl; }");
    expect(plannedConfig({ ...plan, changes: [] })).toBeUndefined();
    expect(configBody("server {}\n")).toBe("server {}");
  });
});
