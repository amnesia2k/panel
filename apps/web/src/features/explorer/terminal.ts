/**
 * The command that does what the panel is about to do, shown as "In a
 * terminal: …" under every action, so people learn the shell as they go
 * and can do it over SSH when the panel isn't there.
 */

/** Characters a shell leaves alone in a word. */
const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** One argument, quoted for bash only when it needs it. */
export function shellQuote(arg: string): string {
  if (arg !== "" && SAFE_WORD.test(arg)) return arg;
  return `'${arg.replaceAll("'", "'\\''")}'`;
}

function cmd(sudo: boolean, ...args: string[]): string {
  return (sudo ? "sudo " : "") + args.map((a, i) => (i === 0 ? a : shellQuote(a))).join(" ");
}

/** Each action's command. sudo when View as root is on. */
export const terminal = {
  list: (path: string, sudo: boolean) => cmd(sudo, "ls", "-la", path),
  view: (path: string, sudo: boolean) => cmd(sudo, "less", path),
  edit: (path: string, sudo: boolean) => cmd(sudo, "nano", path),
  makeDir: (path: string, sudo: boolean) => cmd(sudo, "mkdir", path),
  makeFile: (path: string, sudo: boolean) => cmd(sudo, "touch", path),
  move: (from: string, to: string, sudo: boolean) => cmd(sudo, "mv", "-n", from, to),
  copy: (from: string, to: string, sudo: boolean) => cmd(sudo, "cp", "-a", "-n", from, to),
  remove: (path: string, folder: boolean, sudo: boolean) => (folder ? cmd(sudo, "rm", "-r", path) : cmd(sudo, "rm", path)),
  chmod: (path: string, octal: string, recursive: boolean, sudo: boolean) =>
    recursive ? cmd(sudo, "chmod", "-R", octal, path) : cmd(sudo, "chmod", octal, path),
  chown: (path: string, owner: string, group: string, recursive: boolean) => {
    const who = group ? `${owner}:${group}` : owner;
    return recursive ? cmd(true, "chown", "-R", who, path) : cmd(true, "chown", who, path);
  },
  sizes: (path: string, sudo: boolean) => `${cmd(sudo, "du", "-sh", "--one-file-system", path)}/* | sort -h`,
  search: (path: string, query: string, sudo: boolean) =>
    cmd(sudo, "find", path, "-xdev", "-iname", /[*?[]/.test(query) ? query : `*${query}*`),
  compress: (dir: string, names: string[], name: string, format: "tar.gz" | "zip", sudo: boolean) =>
    format === "zip"
      ? `cd ${shellQuote(dir)} && ${cmd(sudo, "zip", "-r", name, ...names)}`
      : cmd(sudo, "tar", "-czf", `${dir === "/" ? "" : dir}/${name}`, "-C", dir, ...names),
  extract: (archive: string, dest: string, sudo: boolean) =>
    /\.zip$/i.test(archive) ? cmd(sudo, "unzip", "-n", archive, "-d", dest) : cmd(sudo, "tar", "-xf", archive, "-C", dest),
  upload: (localName: string, dir: string, account: string) => `scp ${shellQuote(localName)} ${account}@<server-ip>:${shellQuote(dir)}/`,
  download: (path: string, account: string, folder: boolean) =>
    folder ? `scp -r ${account}@<server-ip>:${shellQuote(path)} .` : `scp ${account}@<server-ip>:${shellQuote(path)} .`,
  /** scp takes several remote sources at once. */
  downloadMany: (paths: string[], account: string) => `scp -r ${paths.map((p) => `${account}@<server-ip>:${shellQuote(p)}`).join(" ")} .`,
  info: (path: string, sudo: boolean) => `${cmd(sudo, "stat", path)} && ${cmd(sudo, "file", path)}`,
  // Several chosen entries at once: the same commands take a list of names.
  removeMany: (paths: string[], anyFolder: boolean, sudo: boolean) => (anyFolder ? cmd(sudo, "rm", "-r", ...paths) : cmd(sudo, "rm", ...paths)),
  moveMany: (paths: string[], destDir: string, sudo: boolean) => cmd(sudo, "mv", "-n", "-t", destDir, ...paths),
  chmodMany: (paths: string[], octal: string, recursive: boolean, sudo: boolean) =>
    recursive ? cmd(sudo, "chmod", "-R", octal, ...paths) : cmd(sudo, "chmod", octal, ...paths),
  chownMany: (paths: string[], owner: string, group: string, recursive: boolean) => {
    const who = group ? `${owner}:${group}` : owner;
    return recursive ? cmd(true, "chown", "-R", who, ...paths) : cmd(true, "chown", who, ...paths);
  },
};
