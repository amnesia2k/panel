import { describe, expect, it } from "vitest";
import { parseJsonc } from "./jsonc";
import { extendsCandidates, joinInside, loadCompilerOptions, toMonacoOptions } from "./tsconfig";

describe("parseJsonc", () => {
  it("allows comments and trailing commas but keeps strings", () => {
    expect(parseJsonc(`{
      // a comment
      "url": "https://example.com/a", /* block */
      "list": [1, 2,],
    }`)).toEqual({ url: "https://example.com/a", list: [1, 2] });
  });
  it("keeps escaped quotes", () => {
    expect(parseJsonc(String.raw`{"a": "x\"//y"}`)).toEqual({ a: 'x"//y' });
  });
});

describe("tsconfig", () => {
  it("stays inside the folder", () => {
    expect(joinInside("apps/web", "../api/tsconfig.json")).toBe("apps/api/tsconfig.json");
    expect(joinInside("", "../etc/passwd")).toBeUndefined();
    expect(extendsCandidates("tsconfig.json", "../outside.json")).toEqual([]);
    expect(extendsCandidates("tsconfig.json", "/etc/x.json")).toEqual([]);
    expect(extendsCandidates("apps/web/tsconfig.json", "@tsconfig/node22/tsconfig.json")).toEqual([
      "apps/web/node_modules/@tsconfig/node22/tsconfig.json",
      "apps/node_modules/@tsconfig/node22/tsconfig.json",
      "node_modules/@tsconfig/node22/tsconfig.json",
    ]);
  });

  it("follows extends, nearer options winning", async () => {
    const files: Record<string, string> = {
      "tsconfig.json": "{ \"extends\": \"./tsconfig.base\", \"compilerOptions\": { \"strict\": false, } }",
      "tsconfig.base.json": "{ \"extends\": \"@tsconfig/node22/tsconfig.json\", \"compilerOptions\": { \"strict\": true, \"jsx\": \"react-jsx\" } }",
      "node_modules/@tsconfig/node22/tsconfig.json": "{ \"compilerOptions\": { \"target\": \"ES2022\", \"module\": \"NodeNext\" } }",
    };
    const options = await loadCompilerOptions("tsconfig.json", async (p) => files[p]);
    expect(options).toEqual({ target: "ES2022", module: "NodeNext", strict: false, jsx: "react-jsx" });
    expect(toMonacoOptions({ ...options, moduleResolution: "Bundler", lib: ["DOM", "ES2022"], paths: {} })).toEqual({
      target: 9,
      module: 199,
      jsx: 4,
      moduleResolution: 100,
      strict: false,
      lib: ["dom", "es2022"],
    });
  });

  it("stops on an extends loop", async () => {
    const options = await loadCompilerOptions("tsconfig.json", async () => "{ \"extends\": \"./tsconfig.json\", \"compilerOptions\": { \"strict\": true } }");
    expect(options).toEqual({ strict: true });
  });
});
