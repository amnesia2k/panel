import type { Filesystem } from "./monitoring-contracts";

const ROOT_MOUNT = "/";

/**
 * The disk the Storage tile reports: `/`, where the OS and usually the apps
 * live. A server whose `/` isn't listed (a container) falls back to its
 * biggest disk, the one most likely to fill up and matter.
 */
export function primaryFilesystem(filesystems: readonly Filesystem[]): Filesystem | undefined {
  const root = filesystems.find((fs) => fs.mount === ROOT_MOUNT);
  if (root) return root;
  return filesystems.reduce<Filesystem | undefined>(
    (biggest, fs) => (!biggest || fs.totalBytes > biggest.totalBytes ? fs : biggest),
    undefined,
  );
}
