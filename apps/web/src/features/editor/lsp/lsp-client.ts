import { notifySessionExpired } from "@/lib/api/clients";
import { basePath } from "@/lib/base-path";
import { lspStreamUrl, sendLsp, startLsp, stopLsp, streamFrameSchema, type LspServer, type LspStart } from "./lsp-api";
import { fileUri } from "./lsp-convert";

/** What the editor shows for a server. */
export type LspState = { status: "starting" } | { status: "running" } | { status: "off"; reason: string };

/** How the client reaches the API; tests pass a fake. */
export interface LspTransport {
  start: (dir: string, server: LspServer) => Promise<LspStart>;
  send: (id: string, messages: string[]) => Promise<unknown>;
  stop: (id: string) => Promise<unknown>;
  openStream: (id: string) => StreamSocket;
}

/** The parts of a browser WebSocket the client uses. */
export interface StreamSocket {
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  close: () => void;
}

export const browserTransport: LspTransport = {
  start: startLsp,
  send: sendLsp,
  stop: stopLsp,
  openStream: (id) => new WebSocket(lspStreamUrl(window.location, basePath(), id)) as unknown as StreamSocket,
};

/** Close code for "the session ended" (as on the live socket). */
const CLOSE_SESSION_ENDED = 4001;
/** A request the server never answers is given up on, so the editor never hangs on it. */
const REQUEST_TIMEOUT_MS = 30_000;
/** Messages typed in a burst go in one POST. */
const FLUSH_MS = 15;

type Json = Record<string, unknown>;
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
type Listener = (params: unknown) => void;

/**
 * One language server for the editor: starts it through the API, sends
 * requests and notifications (batched, strictly in order), matches
 * answers, and answers the few requests a server makes of its editor.
 */
export class LspClient {
  state: LspState = { status: "starting" };
  private id?: string;
  private socket?: StreamSocket;
  private nextRequest = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Map<string, Set<Listener>>();
  private queue: string[] = [];
  private flushing?: Promise<void>;
  private flushTimer?: ReturnType<typeof setTimeout>;
  private disposed = false;
  /** Resolves once initialize has been answered (or the server is off). */
  readonly ready: Promise<boolean>;
  private settleReady!: (ok: boolean) => void;
  /** The server's capabilities from initialize. */
  capabilities: Json = {};

  constructor(
    readonly dir: string,
    readonly server: LspServer,
    private readonly onState: (state: LspState) => void,
    private readonly transport: LspTransport = browserTransport,
  ) {
    this.ready = new Promise((resolve) => {
      this.settleReady = resolve;
    });
  }

  async start(): Promise<void> {
    let started: LspStart;
    try {
      started = await this.transport.start(this.dir, this.server);
    } catch (error: unknown) {
      this.off(error instanceof Error ? error.message : "The language server didn't start.");
      return;
    }
    if (this.disposed) {
      if (started.id) void this.transport.stop(started.id).catch(() => undefined);
      return;
    }
    if (!started.running || !started.id) {
      this.off(started.reason ?? "The language server isn't running.");
      return;
    }
    this.id = started.id;
    const socket = this.transport.openStream(started.id);
    this.socket = socket;
    socket.onmessage = (event) => this.onFrame(event.data);
    socket.onclose = (event) => {
      if (event.code === CLOSE_SESSION_ENDED) notifySessionExpired();
      this.off(this.state.status === "off" ? this.state.reason : "The connection to the language server closed.");
    };
    try {
      const result = (await this.request("initialize", this.initializeParams())) as { capabilities?: Json };
      this.capabilities = result.capabilities ?? {};
      this.notify("initialized", {});
      this.setState({ status: "running" });
      this.settleReady(true);
    } catch (error: unknown) {
      this.off(error instanceof Error ? error.message : "The language server didn't answer.");
    }
  }

  /** Sends a request and waits for its answer. */
  request(method: string, params: unknown): Promise<unknown> {
    if (this.state.status === "off") return Promise.reject(new Error(this.state.reason));
    const id = this.nextRequest++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} took too long`));
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      this.enqueue({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.state.status === "off") return;
    this.enqueue({ jsonrpc: "2.0", method, params });
  }

  /** Listens for a server notification (publishDiagnostics, showMessage). */
  on(method: string, listener: Listener): () => void {
    const set = this.listeners.get(method) ?? new Set();
    set.add(listener);
    this.listeners.set(method, set);
    return () => set.delete(listener);
  }

  /** Waits until everything queued so far has been handed to the API. */
  async flush(): Promise<void> {
    clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    while (this.queue.length > 0 || this.flushing) {
      if (this.flushing) {
        await this.flushing;
        continue;
      }
      const batch = this.queue;
      this.queue = [];
      this.flushing = this.sendBatch(batch).finally(() => {
        this.flushing = undefined;
      });
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.flushTimer);
    this.socket?.close();
    if (this.id) void this.transport.stop(this.id).catch(() => undefined);
    this.off("The editor was closed.");
  }

  private initializeParams() {
    const rootUri = fileUri(this.dir);
    return {
      processId: null,
      clientInfo: { name: "Panel code editor" },
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: this.dir.split("/").pop() ?? this.dir }],
      capabilities: {
        textDocument: {
          synchronization: { didSave: true, dynamicRegistration: false },
          publishDiagnostics: { relatedInformation: false },
          completion: {
            completionItem: { snippetSupport: true, documentationFormat: ["markdown", "plaintext"], labelDetailsSupport: true },
            contextSupport: true,
          },
          hover: { contentFormat: ["markdown", "plaintext"] },
          definition: { linkSupport: true },
        },
        workspace: { configuration: true, workspaceFolders: true },
        window: { workDoneProgress: false },
      },
    };
  }

  private enqueue(message: Json): void {
    this.queue.push(JSON.stringify(message));
    this.flushTimer ??= setTimeout(() => void this.flush(), FLUSH_MS);
  }

  private async sendBatch(batch: string[]): Promise<void> {
    if (!this.id || batch.length === 0 || this.state.status === "off") return;
    try {
      await this.transport.send(this.id, batch);
    } catch (error: unknown) {
      this.off(error instanceof Error ? error.message : "The language server stopped.");
    }
  }

  private onFrame(data: unknown): void {
    if (typeof data !== "string") return;
    let frame;
    try {
      frame = streamFrameSchema.safeParse(JSON.parse(data));
    } catch {
      return;
    }
    if (!frame.success) return;
    if (frame.data.t === "state") {
      if (!frame.data.running) this.off(frame.data.reason ?? "The language server stopped.");
      return;
    }
    for (const raw of frame.data.messages) {
      try {
        this.onMessage(JSON.parse(raw) as Json);
      } catch {
        // One bad message doesn't stop the rest.
      }
    }
  }

  private onMessage(message: Json): void {
    const { id, method } = message;
    if (typeof method === "string") {
      if (id !== undefined) this.answerServer(id, method, message.params);
      else for (const listener of this.listeners.get(method) ?? []) listener(message.params);
      return;
    }
    if (typeof id !== "number") return;
    const waiting = this.pending.get(id);
    if (!waiting) return;
    this.pending.delete(id);
    clearTimeout(waiting.timer);
    const error = message.error as { message?: string } | undefined;
    if (error) waiting.reject(new Error(error.message ?? "The language server refused the request."));
    else waiting.resolve(message.result);
  }

  /** The requests servers make of an editor, answered so they carry on. */
  private answerServer(id: unknown, method: string, params: unknown): void {
    const reply = (result: unknown) => this.enqueue({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "workspace/configuration": {
        const items = (params as { items?: unknown[] } | undefined)?.items ?? [];
        reply(items.map(() => ({})));
        return;
      }
      case "client/registerCapability":
      case "client/unregisterCapability":
      case "window/workDoneProgress/create":
        reply(null);
        return;
      case "workspace/workspaceFolders":
        reply([{ uri: fileUri(this.dir), name: this.dir.split("/").pop() ?? this.dir }]);
        return;
      case "workspace/applyEdit":
        // The editor never asks for server-side edits; refuse rather than
        // change files the user hasn't seen.
        reply({ applied: false, failureReason: "The panel's editor doesn't apply edits from the server." });
        return;
      default:
        this.enqueue({ jsonrpc: "2.0", id, error: { code: -32601, message: `${method} isn't supported by the panel's editor` } });
    }
  }

  private off(reason: string): void {
    if (this.state.status === "off") return;
    for (const waiting of this.pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(new Error(reason));
    }
    this.pending.clear();
    this.queue = [];
    this.socket?.close();
    this.setState({ status: "off", reason });
    this.settleReady(false);
  }

  private setState(state: LspState): void {
    this.state = state;
    if (!this.disposed || state.status === "off") this.onState(state);
  }
}
