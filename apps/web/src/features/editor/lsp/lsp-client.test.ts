import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LspClient, type LspState, type LspTransport, type StreamSocket } from "./lsp-client";

vi.mock("@/lib/api/clients", () => ({ notifySessionExpired: vi.fn() }));

interface Fake {
  transport: LspTransport;
  sent: Record<string, unknown>[][];
  socket: StreamSocket;
  push: (...messages: unknown[]) => void;
}

function fakeTransport(start: Awaited<ReturnType<LspTransport["start"]>> = { id: "ab12", running: true }): Fake {
  const sent: Record<string, unknown>[][] = [];
  const socket: StreamSocket = { onmessage: null, onclose: null, close: vi.fn() };
  const transport: LspTransport = {
    start: vi.fn(async () => start),
    send: vi.fn(async (_id: string, messages: string[]) => {
      sent.push(messages.map((m) => JSON.parse(m) as Record<string, unknown>));
    }),
    stop: vi.fn(async () => undefined),
    openStream: vi.fn(() => socket),
  };
  const push = (...messages: unknown[]) =>
    socket.onmessage?.({ data: JSON.stringify({ t: "lsp", messages: messages.map((m) => JSON.stringify(m)) }) });
  return { transport, sent, socket, push };
}

async function settle() {
  await vi.advanceTimersByTimeAsync(20);
}

describe("LspClient", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reports off with the helper's reason when the server isn't started", async () => {
    const fake = fakeTransport({ running: false, reason: "This folder has no node_modules." });
    const states: LspState[] = [];
    const client = new LspClient("/srv/app", "typescript", (s) => states.push(s), fake.transport);
    await client.start();
    expect(states).toEqual([{ status: "off", reason: "This folder has no node_modules." }]);
    expect(await client.ready).toBe(false);
    expect(fake.transport.openStream).not.toHaveBeenCalled();
  });

  it("initializes, then runs, sending messages in order", async () => {
    const fake = fakeTransport();
    const states: LspState[] = [];
    const client = new LspClient("/srv/app", "typescript", (s) => states.push(s), fake.transport);
    const started = client.start();
    await settle();
    const init = fake.sent[0]?.[0];
    expect(init).toMatchObject({ method: "initialize", params: { rootUri: "file:///srv/app" } });
    fake.push({ jsonrpc: "2.0", id: init?.id, result: { capabilities: { hoverProvider: true } } });
    await started;
    expect(states.at(-1)).toEqual({ status: "running" });
    expect(client.capabilities).toEqual({ hoverProvider: true });

    client.notify("textDocument/didOpen", { n: 1 });
    client.notify("textDocument/didChange", { n: 2 });
    await client.flush();
    const methods = fake.sent.flat().map((m) => m.method);
    expect(methods).toEqual(["initialize", "initialized", "textDocument/didOpen", "textDocument/didChange"]);
  });

  it("answers the server's configuration requests and refuses unknown ones", async () => {
    const fake = fakeTransport();
    const client = new LspClient("/srv/app", "eslint", () => undefined, fake.transport);
    const started = client.start();
    await settle();
    fake.push({ jsonrpc: "2.0", id: fake.sent[0]?.[0]?.id, result: {} });
    await started;
    fake.push(
      { jsonrpc: "2.0", id: 7, method: "workspace/configuration", params: { items: [{}, {}] } },
      { jsonrpc: "2.0", id: 8, method: "workspace/executeCommand", params: {} },
    );
    await client.flush();
    const replies = fake.sent.flat().filter((m) => m.id === 7 || m.id === 8);
    expect(replies[0]).toMatchObject({ id: 7, result: [{}, {}] });
    expect(replies[1]).toMatchObject({ id: 8, error: { code: -32601 } });
  });

  it("turns off when the stream says the server stopped, failing pending requests", async () => {
    const fake = fakeTransport();
    const states: LspState[] = [];
    const client = new LspClient("/srv/app", "typescript", (s) => states.push(s), fake.transport);
    const started = client.start();
    await settle();
    fake.push({ jsonrpc: "2.0", id: fake.sent[0]?.[0]?.id, result: {} });
    await started;
    const hover = client.request("textDocument/hover", {});
    fake.socket.onmessage?.({ data: JSON.stringify({ t: "state", running: false, reason: "Stopped after 20 minutes without edits." }) });
    await expect(hover).rejects.toThrow("Stopped after 20 minutes without edits.");
    expect(states.at(-1)).toEqual({ status: "off", reason: "Stopped after 20 minutes without edits." });
  });

  it("stops the server when disposed", async () => {
    const fake = fakeTransport();
    const client = new LspClient("/srv/app", "typescript", () => undefined, fake.transport);
    void client.start();
    await settle();
    client.dispose();
    expect(fake.transport.stop).toHaveBeenCalledWith("ab12");
    expect(fake.socket.close).toHaveBeenCalled();
  });
});
