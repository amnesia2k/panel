import { describe, expect, it } from "vitest";
import type { Filesystem } from "./monitoring-contracts";
import { primaryFilesystem } from "./monitoring-storage";

const disk = (mount: string, totalBytes: number): Filesystem => ({
  mount,
  device: "/dev/sda1",
  type: "ext4",
  totalBytes,
  usedBytes: 0,
  availableBytes: totalBytes,
  usedPercent: 0,
});

describe("primaryFilesystem", () => {
  it("picks / even when another disk is bigger", () => {
    expect(primaryFilesystem([disk("/data", 500), disk("/", 50)])?.mount).toBe("/");
  });

  it("falls back to the biggest disk when / isn't listed", () => {
    expect(primaryFilesystem([disk("/etc/hosts", 10), disk("/srv", 90)])?.mount).toBe("/srv");
  });

  it("has nothing to show without disks", () => {
    expect(primaryFilesystem([])).toBeUndefined();
  });
});
