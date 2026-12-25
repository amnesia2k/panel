import { describe, expect, it } from "vitest";
import type { DockerContainer, DockerStat } from "./docker-contracts";
import { containerStateLabel, containerTone, cpuPercent, firstPublicPort, formatPort, groupContainers, imageName, shortId } from "./docker-format";

const container = (over: Partial<DockerContainer>): DockerContainer => ({
  id: "a1",
  name: "api",
  image: "node:22",
  state: "running",
  status: "Up 3 hours",
  created: 0,
  ports: [],
  ...over,
});

describe("groupContainers", () => {
  it("groups by Compose project, loose containers last", () => {
    const groups = groupContainers([
      container({ name: "solo" }),
      container({ name: "web", project: "shop", workingDir: "/var/www/shop" }),
      container({ name: "admin", project: "bridgepay" }),
      container({ name: "db", project: "shop" }),
    ]);
    expect(groups.map((g) => g.project)).toEqual(["bridgepay", "shop", undefined]);
    expect(groups[1]?.containers.map((c) => c.name)).toEqual(["web", "db"]);
    expect(groups[1]?.workingDir).toBe("/var/www/shop");
  });
});

describe("states", () => {
  it("tells a clean stop from a crash", () => {
    expect(containerStateLabel(container({ state: "exited", status: "Exited (0) 2 days ago" }))).toBe("Stopped");
    expect(containerStateLabel(container({ state: "exited", status: "Exited (137) 1 hour ago" }))).toBe("Crashed");
    expect(containerTone(container({ state: "exited", status: "Exited (1) 1 hour ago" }))).toBe("danger");
    expect(containerTone(container({ state: "exited", status: "Exited (0) 1 hour ago" }))).toBe("neutral");
    expect(containerTone(container({}))).toBe("healthy");
  });
});

describe("ports", () => {
  it("shows published and internal ports", () => {
    expect(formatPort({ private: 3000, public: 8080, type: "tcp" })).toBe("8080 → 3000");
    expect(formatPort({ private: 53, type: "udp" })).toBe("53/udp");
    expect(firstPublicPort(container({ ports: [{ private: 9229, type: "tcp" }, { private: 3000, public: 8080, type: "tcp" }] }))).toBe(8080);
  });
});

describe("cpuPercent", () => {
  const stat = (cpu: number, system: number): DockerStat => ({ id: "a1", cpuTotal: cpu, systemTotal: system, onlineCpus: 4, memoryUsed: 0, memoryLimit: 0 });

  it("needs two samples and compares them", () => {
    expect(cpuPercent(undefined, stat(100, 1000))).toBeUndefined();
    expect(cpuPercent(stat(100, 1000), stat(200, 2000))).toBe(10);
  });

  it("ignores a counter that went back (the container restarted)", () => {
    expect(cpuPercent(stat(500, 1000), stat(100, 2000))).toBeUndefined();
  });
});

describe("images", () => {
  it("names untagged images by short ID", () => {
    expect(shortId("sha256:0123456789abcdef")).toBe("0123456789ab");
    expect(imageName({ id: "sha256:0123456789abcdef", tags: [], size: 0, created: 0, containers: 0 })).toBe("<untagged> 0123456789ab");
  });
});
