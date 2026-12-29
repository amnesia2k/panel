import { Injectable, Logger } from '@nestjs/common';
import { createServer, isIP, type Server, type Socket } from 'node:net';
import type { Client, ClientChannel, ConnectConfig } from 'ssh2';
import { CONNECT_TIMEOUT_MS } from '../databases.constants';
import {
  checkPrivateKeyText,
  checkTunnelTargetAddress,
  checkTunnelTargetName,
  fingerprintOf,
  parseGetentHosts,
  sameFingerprint,
  SshTunnelError,
} from '../domain/ssh-tunnel';

type Ssh2Module = typeof import('ssh2');

/** SSH keepalives every 15 s; three unanswered and the tunnel counts as gone. */
const KEEPALIVE_MS = 15_000;
const KEEPALIVE_MISSES = 3;
/** `getent hosts` on the jump host gets this long before the name is forwarded as it is. */
const RESOLVE_TIMEOUT_MS = 5_000;
/** getent's answer is a few lines; anything longer is not getent. */
const MAX_RESOLVE_OUTPUT = 16 * 1024;

/** Where the tunnel goes and how it logs in. Secrets are decrypted only for this. */
export interface TunnelSpec {
  /** The jump host's checked address (network guard), never its name. */
  jumpAddress: string;
  /** The jump host as typed, for messages. */
  jumpName: string;
  jumpPort: number;
  username: string;
  privateKey: string;
  passphrase: string;
  /** The pinned fingerprint; '' trusts the first key seen (Test connection only). */
  hostKey: string;
  /** The database as the jump host reaches it: a name it resolves, or an address. */
  targetHost: string;
  targetPort: number;
}

/** What Test connection learns on the way: the jump host's fingerprint. */
export interface TunnelReport {
  hostKey?: string;
}

/** A local port that leads, through the jump host, to the database. */
export interface OpenTunnel {
  /** Listens on 127.0.0.1: the driver connects here. */
  readonly port: number;
  readonly hostKey: string;
  /** The address the jump host connects to (or the name, when it couldn't say). */
  readonly target: string;
  /** Why the jump host last refused to forward a connection, for a clear error. */
  readonly forwardError: SshTunnelError | null;
  /** Called once when the SSH connection ends, however it ends. */
  onClosed(listener: () => void): void;
  close(): Promise<void>;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * SSH tunnels through a jump host with a key (PLAN.md 5.9.5), with `ssh2`
 * in pure-JavaScript mode: its optional native crypto add-on and
 * cpu-features are never built or shipped (the release build removes
 * them), and ssh2 uses Node's own crypto instead.
 *
 * Each tunnel is one SSH connection and a listener on 127.0.0.1 with a
 * random port; the database driver connects to that port as if it were
 * the database. The pool that uses it closes it (DatabasePoolsService).
 * Trade-off: while a tunnel is open, another account on this server
 * could connect to that local port too, as with `ssh -L`. It still needs
 * the database's own login, and tunnels close after 5 idle minutes.
 */
@Injectable()
export class DatabaseTunnelsService {
  private readonly logger = new Logger(DatabaseTunnelsService.name);
  private ssh2?: Ssh2Module;

  /** Loaded on first use: a panel without tunnels pays no memory for it. */
  private async driver(): Promise<Ssh2Module> {
    this.ssh2 ??= await import('ssh2');
    return this.ssh2;
  }

  /** Checks a pasted key (and its passphrase) before it is saved. */
  async checkPrivateKey(privateKey: string, passphrase: string): Promise<void> {
    checkPrivateKeyText(privateKey);
    const { utils } = await this.driver();
    const parsed = utils.parseKey(privateKey, passphrase || undefined);
    const key = Array.isArray(parsed) ? (parsed[0] as unknown) : parsed;
    if (key instanceof Error) {
      if (/no passphrase/i.test(key.message))
        throw new SshTunnelError(
          'bad_key',
          'The key is protected by a passphrase. Enter it too.',
        );
      if (/passphrase|decrypt|bad decrypt/i.test(key.message))
        throw new SshTunnelError(
          'bad_key',
          "The passphrase doesn't open this key.",
        );
      throw new SshTunnelError(
        'bad_key',
        "The panel couldn't read that private key. Paste an ed25519, ECDSA or RSA key in OpenSSH or PEM form.",
      );
    }
    const typed = key as { isPrivateKey?: () => boolean };
    if (typed.isPrivateKey && !typed.isPrivateKey())
      throw new SshTunnelError(
        'bad_key',
        'That is a public key. Paste the private key, the file without .pub.',
      );
  }

  async open(spec: TunnelSpec, report?: TunnelReport): Promise<OpenTunnel> {
    const { client, hostKey } = await this.connect(spec, report);
    try {
      const target = await this.resolveTarget(client, spec.targetHost);
      return await this.listen(client, spec, target, hostKey);
    } catch (error) {
      client.end();
      throw error;
    }
  }

  private async connect(
    spec: TunnelSpec,
    report?: TunnelReport,
  ): Promise<{ client: Client; hostKey: string }> {
    const { Client: SshClient } = await this.driver();
    const client = new SshClient();
    let seen = '';
    const config: ConnectConfig = {
      host: spec.jumpAddress,
      port: spec.jumpPort,
      username: spec.username,
      privateKey: spec.privateKey,
      passphrase: spec.passphrase || undefined,
      readyTimeout: CONNECT_TIMEOUT_MS,
      keepaliveInterval: KEEPALIVE_MS,
      keepaliveCountMax: KEEPALIVE_MISSES,
      // The key only: never a password prompt or this server's ssh-agent.
      tryKeyboard: false,
      hostVerifier: (key: Buffer) => {
        seen = fingerprintOf(key);
        if (report) report.hostKey = seen;
        return spec.hostKey === '' || sameFingerprint(seen, spec.hostKey);
      },
    };
    return new Promise((resolve, reject) => {
      client.once('ready', () => {
        // Later errors (a dropped connection) end in 'close'; the event
        // mustn't crash the API.
        client.on('error', () => undefined);
        resolve({ client, hostKey: seen });
      });
      client.once('error', (error: Error & { level?: string }) => {
        reject(this.connectError(error, spec, seen));
      });
      try {
        client.connect(config);
      } catch (error) {
        // A key ssh2 can't parse throws here, before any connection.
        reject(
          new SshTunnelError(
            'bad_key',
            /passphrase/i.test(message(error))
              ? "The key's passphrase is missing or wrong."
              : "The panel couldn't read the saved private key. Paste it again.",
          ),
        );
      }
    });
  }

  private connectError(
    error: Error & { level?: string },
    spec: TunnelSpec,
    seen: string,
  ): SshTunnelError {
    const where = `${spec.jumpName}:${spec.jumpPort}`;
    if (
      spec.hostKey !== '' &&
      seen !== '' &&
      !sameFingerprint(seen, spec.hostKey)
    ) {
      return new SshTunnelError(
        'host_key_changed',
        `The jump host's key has changed: it was ${spec.hostKey}, it is now ${seen}. If ${spec.jumpName} was rebuilt or its SSH keys replaced, check the new fingerprint on it and replace the saved one. Otherwise someone may be intercepting the connection: don't.`,
        seen,
      );
    }
    if (error.level === 'client-authentication')
      return new SshTunnelError(
        'auth_failed',
        `${where} refused the key for ${spec.username}. Check the user name, and that the key's .pub line is in ~${spec.username}/.ssh/authorized_keys there.`,
      );
    if (error.level === 'client-timeout')
      return new SshTunnelError(
        'unreachable',
        `The jump host ${where} didn't answer in time. Check its address and port, and that its firewall lets this server in.`,
      );
    return new SshTunnelError(
      'unreachable',
      `The panel couldn't reach the jump host ${where} over SSH. Check its address and port, and that sshd runs there.`,
    );
  }

  /**
   * The network guard, as the jump host sees the target: a name is looked
   * up there (getent hosts) and every address it gives is checked, then
   * the tunnel connects to the checked address, so the name can't change
   * in between. A jump host that can't run commands (a forced command,
   * no shell) gets the name itself, checked only against the known
   * metadata names: that is the trade-off ENDPOINTS.md describes.
   */
  private async resolveTarget(client: Client, host: string): Promise<string> {
    const name = host.trim().replace(/^\[|\]$/g, '');
    checkTunnelTargetName(name);
    if (isIP(name) !== 0) return checkTunnelTargetAddress(name);
    // The name goes into a command line on the jump host: letters, digits,
    // dots and hyphens only, so no shell character can reach it. Checked
    // here, at the command, as well as in checkTunnelTargetName.
    if (!/^[A-Za-z0-9.-]+$/.test(name))
      throw new SshTunnelError(
        'forward_refused',
        'Give the database host as a plain name or address, as the jump host reaches it.',
      );
    const addresses = parseGetentHosts(
      await this.exec(client, `getent hosts ${name}`),
    );
    if (addresses.length === 0) return name;
    for (const address of addresses) checkTunnelTargetAddress(address);
    return addresses[0] ?? name;
  }

  /** Runs one command on the jump host; '' when it can't (no shell, refused, slow). */
  private exec(client: Client, command: string): Promise<string> {
    return new Promise((resolve) => {
      let output = '';
      let settled = false;
      const done = (value: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => done(''), RESOLVE_TIMEOUT_MS);
      client.exec(command, (error, stream) => {
        if (error) return done('');
        stream.on('data', (chunk: Buffer) => {
          output += chunk.toString('utf8');
          if (output.length > MAX_RESOLVE_OUTPUT) {
            stream.close();
            done('');
          }
        });
        stream.stderr.on('data', () => undefined);
        stream.on('close', () => done(output));
      });
    });
  }

  private async listen(
    client: Client,
    spec: TunnelSpec,
    target: string,
    hostKey: string,
  ): Promise<OpenTunnel> {
    const sockets = new Set<Socket>();
    const listeners: Array<() => void> = [];
    let forwardError: SshTunnelError | null = null;
    let closed = false;

    const server: Server = createServer({ pauseOnConnect: true }, (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => undefined);
      client.forwardOut(
        '127.0.0.1',
        0,
        target,
        spec.targetPort,
        (error: Error | undefined, channel: ClientChannel) => {
          if (error) {
            forwardError = new SshTunnelError(
              'forward_refused',
              `The jump host couldn't open a connection to ${spec.targetHost}:${spec.targetPort}. Forwarding may be off there (AllowTcpForwarding in sshd_config), not allowed for this key (permitopen in authorized_keys), or nothing listens on that address.`,
            );
            socket.destroy();
            return;
          }
          channel.on('error', () => socket.destroy());
          socket.pipe(channel).pipe(socket);
          socket.resume();
        },
      );
    });

    const shutDown = () => {
      if (closed) return;
      closed = true;
      server.close();
      for (const socket of sockets) socket.destroy();
      for (const listener of listeners.splice(0)) listener();
    };
    client.on('close', shutDown);

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      // Port 0: the system picks a free one. Only this server can reach it.
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    this.logger.log(JSON.stringify({ event: 'database_tunnel_opened', port }));

    return {
      port,
      hostKey,
      target,
      get forwardError() {
        return forwardError;
      },
      onClosed: (listener) => {
        if (closed) listener();
        else listeners.push(listener);
      },
      close: () => {
        shutDown();
        client.end();
        return Promise.resolve();
      },
    };
  }
}
