/** Cumulative traffic of one network interface since boot. */
export interface InterfaceCounters {
  name: string;
  rxBytes: number;
  txBytes: number;
}

/** Position of the byte counters after the "iface:" label in /proc/net/dev. */
const RX_BYTES_FIELD = 0;
const TX_BYTES_FIELD = 8;

/** Parses /proc/net/dev (two header lines, then "  eth0: rx... tx..."). */
export function parseNetDev(text: string): InterfaceCounters[] {
  const interfaces: InterfaceCounters[] = [];
  for (const line of text.split('\n')) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const name = line.slice(0, colon).trim();
    // The header lines contain "|" and no digits in this position.
    if (!name || name.includes('|')) continue;
    const fields = line
      .slice(colon + 1)
      .trim()
      .split(/\s+/)
      .map(Number);
    const rxBytes = fields[RX_BYTES_FIELD];
    const txBytes = fields[TX_BYTES_FIELD];
    if (!Number.isFinite(rxBytes) || !Number.isFinite(txBytes)) continue;
    interfaces.push({ name, rxBytes: rxBytes!, txBytes: txBytes! });
  }
  return interfaces;
}

/**
 * Devices that only carry traffic between containers or VMs on this server:
 * Docker and libvirt bridges, veth pairs, Kubernetes CNI overlays.
 */
const LOCAL_ONLY_DEVICE =
  /^(docker|br-|veth|virbr|cni|flannel|cali|vxlan|kube)/;

/**
 * The interfaces that carry the server's own traffic: everything except
 * loopback and virtual devices. Virtual devices mirror traffic that already
 * crossed a real interface, so counting them would show Docker-heavy
 * servers using twice their bandwidth.
 *
 * Container-based VPSs (OpenVZ, LXC) have no physical interface at all:
 * their eth0 or venet0 is itself virtual. When nothing physical is left,
 * every interface counts except the container plumbing above.
 */
export function serverInterfaceNames(
  names: readonly string[],
  virtualNames: ReadonlySet<string>,
): Set<string> {
  const candidates = names.filter((name) => name !== 'lo');
  const physical = candidates.filter((name) => !virtualNames.has(name));
  if (physical.length > 0) return new Set(physical);
  return new Set(candidates.filter((name) => !LOCAL_ONLY_DEVICE.test(name)));
}

/** The interfaces among `interfaces` that carry the server's traffic. */
export function countedInterfaces(
  interfaces: readonly InterfaceCounters[],
  virtualNames: ReadonlySet<string>,
): InterfaceCounters[] {
  const counted = serverInterfaceNames(
    interfaces.map((iface) => iface.name),
    virtualNames,
  );
  return interfaces.filter((iface) => counted.has(iface.name));
}
