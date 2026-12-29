import { describe, expect, it } from "vitest";
import { ApiRequestError } from "@/lib/api/request";
import { failureMessage, failureSummary, runEach } from "./bulk";
import { applyCompletion, splitTyped } from "./completion";
import { baseName, crumbs, normalizePath, parentOf, resolvePath, tildePath } from "./paths";
import { bitFor, formatPerm, isWorldWritable, kindLetter, parseOctal, toggleBit, toOctal } from "./perms";
import { shellQuote, terminal } from "./terminal";

const homes = new Map([
  ["alice", "/home/alice"],
  ["www-data", "/var/www"],
]);

describe("resolvePath", () => {
  const resolve = (input: string, cwd = "/etc/nginx") => resolvePath(input, cwd, "/home/alice", homes);

  it("reads what cd takes", () => {
    expect(resolve("/var/log/")).toEqual({ ok: true, path: "/var/log" });
    expect(resolve("~")).toEqual({ ok: true, path: "/home/alice" });
    expect(resolve("~/apps/../notes")).toEqual({ ok: true, path: "/home/alice/notes" });
    expect(resolve("~www-data/html")).toEqual({ ok: true, path: "/var/www/html" });
    expect(resolve("..")).toEqual({ ok: true, path: "/etc" });
    expect(resolve("sites-enabled")).toEqual({ ok: true, path: "/etc/nginx/sites-enabled" });
    expect(resolve("../../../..")).toEqual({ ok: true, path: "/" });
    expect(resolve("  ")).toEqual({ ok: true, path: "/etc/nginx" });
  });

  it("refuses an account that isn't there", () => {
    expect(resolve("~bob")).toMatchObject({ ok: false });
  });
});

describe("path helpers", () => {
  it("normalizes, splits and shortens", () => {
    expect(normalizePath("//etc/./nginx//")).toBe("/etc/nginx");
    expect(parentOf("/")).toBe("/");
    expect(parentOf("/etc/nginx")).toBe("/etc");
    expect(baseName("/etc/nginx")).toBe("nginx");
    expect(crumbs("/etc/nginx").map((c) => c.path)).toEqual(["/", "/etc", "/etc/nginx"]);
    expect(tildePath("/home/alice/apps", "/home/alice")).toBe("~/apps");
    expect(tildePath("/home/alicex", "/home/alice")).toBe("/home/alicex");
  });
});

describe("Tab completion", () => {
  it("splits at the last slash", () => {
    expect(splitTyped("/etc/ngi")).toEqual({ head: "/etc/", prefix: "ngi" });
  });

  it("finishes one match, adding / for a folder", () => {
    expect(applyCompletion("/etc/ngi", [{ name: "nginx", dir: true }], "nginx")).toEqual({ value: "/etc/nginx/", choices: [] });
    expect(applyCompletion("/etc/hos", [{ name: "hosts", dir: false }], "hosts")).toEqual({ value: "/etc/hosts", choices: [] });
  });

  it("fills what several share and lists them", () => {
    const matches = [
      { name: "nginx", dir: true },
      { name: "nginx-old", dir: true },
    ];
    const out = applyCompletion("/etc/n", matches, "nginx");
    expect(out.value).toBe("/etc/nginx");
    expect(out.choices).toHaveLength(2);
  });

  it("leaves the text when nothing matches", () => {
    expect(applyCompletion("/etc/zz", [], "")).toEqual({ value: "/etc/zz", choices: [] });
  });
});

describe("permissions", () => {
  it("writes them as ls does", () => {
    expect(formatPerm(0o755)).toBe("rwxr-xr-x");
    expect(formatPerm(0o640)).toBe("rw-r-----");
    expect(formatPerm(0o4755)).toBe("rwsr-xr-x");
    expect(formatPerm(0o1777)).toBe("rwxrwxrwt");
    expect(formatPerm(0o2644)).toBe("rw-r-Sr--");
    expect(kindLetter("dir")).toBe("d");
    expect(kindLetter("other", "fifo")).toBe("p");
  });

  it("keeps the checkboxes and the octal box in step", () => {
    expect(bitFor("owner", "read")).toBe(0o400);
    expect(bitFor("others", "execute")).toBe(0o001);
    expect(toggleBit(0o750, "group", "write")).toBe(0o770);
    expect(toOctal(0o750)).toBe("750");
    expect(toOctal(0o4755)).toBe("4755");
    expect(parseOctal("0640")).toBe(0o640);
    expect(parseOctal("7777")).toBe(0o7777);
    expect(parseOctal("800")).toBeUndefined();
    expect(parseOctal("rwx")).toBeUndefined();
    expect(isWorldWritable(0o777)).toBe(true);
    expect(isWorldWritable(0o755)).toBe(false);
  });
});

describe("terminal commands", () => {
  it("quotes only what needs it", () => {
    expect(shellQuote("/etc/nginx")).toBe("/etc/nginx");
    expect(shellQuote("my file")).toBe("'my file'");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
    expect(shellQuote("")).toBe("''");
  });

  it("says what the panel does", () => {
    expect(terminal.list("/var/www", false)).toBe("ls -la /var/www");
    expect(terminal.remove("/var/www/old site", true, true)).toBe("sudo rm -r '/var/www/old site'");
    expect(terminal.chmod("/srv/app", "750", true, false)).toBe("chmod -R 750 /srv/app");
    expect(terminal.chown("/srv/app", "www-data", "www-data", false)).toBe("sudo chown www-data:www-data /srv/app");
    expect(terminal.move("/a", "/b", false)).toBe("mv -n /a /b");
    expect(terminal.search("/etc", "*.conf", false)).toBe("find /etc -xdev -iname '*.conf'");
    expect(terminal.search("/etc", "nginx", false)).toBe("find /etc -xdev -iname '*nginx*'");
    expect(terminal.extract("/tmp/a.zip", "/srv/a", false)).toBe("unzip -n /tmp/a.zip -d /srv/a");
    expect(terminal.compress("/srv", ["app"], "app.tar.gz", "tar.gz", false)).toBe("tar -czf /srv/app.tar.gz -C /srv app");
  });
});

describe("terminal commands for several entries", () => {
  it("passes every name to one command", () => {
    expect(terminal.removeMany(["/srv/a", "/srv/b c"], false, false)).toBe("rm /srv/a '/srv/b c'");
    expect(terminal.removeMany(["/srv/a", "/srv/d"], true, true)).toBe("sudo rm -r /srv/a /srv/d");
    expect(terminal.moveMany(["/srv/a", "/srv/b"], "/srv/old", false)).toBe("mv -n -t /srv/old /srv/a /srv/b");
    expect(terminal.chmodMany(["/srv/a", "/srv/b"], "640", false, false)).toBe("chmod 640 /srv/a /srv/b");
    expect(terminal.chownMany(["/srv/a", "/srv/b"], "www-data", "www-data", true)).toBe("sudo chown -R www-data:www-data /srv/a /srv/b");
    expect(terminal.downloadMany(["/srv/a", "/srv/b c"], "alice")).toBe("scp -r alice@<server-ip>:/srv/a alice@<server-ip>:'/srv/b c' .");
  });
});

describe("bulk actions", () => {
  const reauth = () => new ApiRequestError(401, "Enter your password again.", { status: "error", message: "Enter your password again.", data: { statusCode: 401, code: 1006 } });

  it("changes each entry on its own and lists the refusals", async () => {
    const done = new Set<string>();
    const seen: string[] = [];
    const failures = await runEach(["a", "b", "c"], done, async (name) => {
      seen.push(name);
      if (name === "b") throw new Error("Permission denied");
    });
    expect(seen).toEqual(["a", "b", "c"]);
    expect([...done]).toEqual(["a", "c"]);
    expect(failures).toEqual([{ name: "b", message: "Permission denied" }]);
    expect(failureSummary(3, failures)).toBe("2 of 3 done. Not changed:\nb: Permission denied");
  });

  it("stops for the password and skips what is done on the retry", async () => {
    const done = new Set<string>();
    let asked = false;
    const change = async (name: string) => {
      if (name === "b" && !asked) {
        asked = true;
        throw reauth();
      }
    };
    await expect(runEach(["a", "b", "c"], done, change)).rejects.toBeInstanceOf(ApiRequestError);
    expect([...done]).toEqual(["a"]);
    const seen: string[] = [];
    await runEach(["a", "b", "c"], done, async (name) => {
      seen.push(name);
      await change(name);
    });
    expect(seen).toEqual(["b", "c"]);
  });

  it("words a protected path's refusal for a list", () => {
    expect(failureMessage("This path is protected. Type its name to go ahead.")).toMatch(/on its own/);
    expect(failureMessage("Permission denied")).toBe("Permission denied");
  });
});
