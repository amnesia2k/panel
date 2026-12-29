import { describe, expect, it } from "vitest";
import { accountStart, initialValues, toInputs } from "./recipe-form";
import type { RecipeDetail } from "./setup-contracts";

const RECIPE: RecipeDetail = {
  id: "demo",
  title: "Demo",
  description: "",
  group: "base",
  inputs: [
    { name: "timezone", label: "Time zone", help: "", type: "timezone", default: "UTC" },
    { name: "extras", label: "Extras", help: "", type: "choices", options: ["htop", "jq", "vim"], default: ["htop"] },
    { name: "auto_reboot", label: "Reboot", help: "", type: "bool", default: false },
    { name: "port", label: "Port", help: "", type: "port", default: 22 },
    { name: "hostname", label: "Hostname", help: "", type: "hostname" },
  ],
};

describe("initialValues", () => {
  it("fills every field from its default, numbers as text", () => {
    expect(initialValues(RECIPE)).toEqual({
      timezone: "UTC",
      extras: ["htop"],
      auto_reboot: false,
      port: "22",
      hostname: "",
    });
  });
});

describe("initialValues with last applied inputs", () => {
  it("starts from what was applied, ignoring values of the wrong type", () => {
    const values = initialValues(RECIPE, { timezone: "Africa/Lagos", port: 2222, auto_reboot: "yes" });
    expect(values.timezone).toBe("Africa/Lagos");
    expect(values.port).toBe("2222");
    expect(values.auto_reboot).toBe(false);
  });
});

describe("toInputs", () => {
  it("sends typed values and leaves out empty text", () => {
    const result = toInputs(RECIPE, { ...initialValues(RECIPE), timezone: " Africa/Lagos ", port: "2222" });
    expect(result.errors).toEqual({});
    expect(result.inputs).toEqual({ timezone: "Africa/Lagos", extras: ["htop"], auto_reboot: false, port: 2222 });
  });

  it("flags a number field that holds no whole number", () => {
    for (const port of ["22.5", "abc", "1e3"]) {
      const result = toInputs(RECIPE, { ...initialValues(RECIPE), port });
      expect(result.errors).toEqual({ port: "Enter a whole number." });
      expect(result.inputs).not.toHaveProperty("port");
    }
  });
});

describe("toInputs with a password", () => {
  const ACCOUNT: RecipeDetail = {
    id: "admin-user",
    title: "Admin user",
    description: "",
    group: "access",
    inputs: [
      { name: "username", label: "Username", help: "", type: "username" },
      { name: "password", label: "Password", help: "", type: "password" },
      { name: "ssh_key", label: "Key", help: "", type: "sshkey" },
    ],
  };

  it("keeps a password's spaces and leaves an empty one out", () => {
    expect(toInputs(ACCOUNT, { username: " alice ", password: " pass phrase ", ssh_key: "" }).inputs).toEqual({
      username: "alice",
      password: " pass phrase ",
    });
    expect(toInputs(ACCOUNT, { username: "alice", password: "", ssh_key: "  ssh-ed25519 AAAA x \n" }).inputs).toEqual({
      username: "alice",
      ssh_key: "ssh-ed25519 AAAA x",
    });
  });
});

describe("accountStart", () => {
  const NODE: RecipeDetail = {
    id: "node",
    title: "Node.js",
    description: "",
    group: "software",
    accountInput: "user",
    inputs: [{ name: "user", label: "Account", help: "", type: "username" }],
  };

  it("starts from the person logged in, else an account it is done for", () => {
    expect(accountStart(NODE, "sam", ["ola"])).toEqual({ user: "sam" });
    expect(accountStart(NODE, "root", ["ola"])).toEqual({ user: "ola" });
    expect(accountStart(NODE, undefined, [])).toBeUndefined();
  });

  it("leaves recipes that aren't per account alone", () => {
    expect(accountStart(RECIPE, "sam", ["ola"])).toBeUndefined();
  });
});
