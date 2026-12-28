#!/usr/bin/env python3
"""Drives browser terminals from inside the test server, for
run-terminal-test.sh. Standard library only.

  terminal-drive.py socket USER PASSWORD MODE STEPS_JSON
      Logs in through the helper's socket (as root, which the helper lets
      connect, like panelctl), opens a terminal (MODE self or root), attaches
      and runs STEPS, then prints the whole output. A step is
        {"send": "text"}                     typed as is ("\\r" is Enter)
        {"expect": "text", "timeout": 20}    wait until the output has it
        {"resize": [cols, rows]}             terminal.resize
        {"eof": true}                        wait for the stream to end
  terminal-drive.py ws NAME TERMINAL_ID WS_TICKET SEND EXPECT
      Connects the API's WebSocket for a terminal opened with POST
      /api/v1/terminals (session NAME, as setup-api.py keeps it), types SEND,
      waits for EXPECT in the binary output and prints it.

The session files and the panel address are setup-api.py's.
"""
import base64
import json
import os
import socket
import ssl
import struct
import sys
import time
import uuid

HELPER_SOCKET = "/run/panel/helper.sock"
HOST, PORT = "127.0.0.1", 8443
BASE_PATH = "/p-test/api/v1"
ORIGIN = f"https://{HOST}:{PORT}"
TLS = ssl._create_unverified_context()  # noqa: S323 -- self-signed, on the server itself
COLS, ROWS = 100, 30


def fail(message, output=b""):
    sys.stdout.write(output.decode("utf-8", "replace"))
    print(f"\n{message}", file=sys.stderr)
    sys.exit(1)


class Helper:
    """One JSON-RPC connection to the helper."""

    def __init__(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.connect(HELPER_SOCKET)
        self.buf = b""

    def call(self, method, params, ticket=None):
        req = {"id": uuid.uuid4().hex, "method": method, "params": params}
        if ticket:
            req["ticket"] = ticket
        self.sock.sendall(json.dumps(req).encode() + b"\n")
        while b"\n" not in self.buf:
            chunk = self.sock.recv(65536)
            if not chunk:
                fail(f"{method}: the helper closed the connection")
            self.buf += chunk
        line, self.buf = self.buf.split(b"\n", 1)
        reply = json.loads(line)
        if reply.get("error"):
            fail(f"{method}: {reply['error']}")
        return reply["result"]


def read_until(conn, out, want, timeout):
    deadline = time.time() + timeout
    while want.encode() not in out:
        left = deadline - time.time()
        if left <= 0:
            fail(f"timed out waiting for {want!r}", bytes(out))
        conn.settimeout(left)
        try:
            chunk = conn.recv(65536)
        except socket.timeout:
            continue
        if not chunk:
            fail(f"the stream ended before {want!r}", bytes(out))
        out += chunk


def read_to_eof(conn, out, timeout):
    deadline = time.time() + timeout
    while True:
        left = deadline - time.time()
        if left <= 0:
            fail("the stream didn't end", bytes(out))
        conn.settimeout(left)
        try:
            chunk = conn.recv(65536)
        except socket.timeout:
            continue
        if not chunk:
            return
        out += chunk


def drive_socket(user, password, mode, steps):
    control = Helper()
    login = control.call("auth.login", {"username": user, "password": password, "remoteIp": "127.0.0.1"})
    ticket = login["ticket"]
    opened = control.call("terminal.open", {"mode": mode, "cols": COLS, "rows": ROWS, "remoteIp": "127.0.0.1"}, ticket)
    tid = opened["terminal"]["id"]
    stream = Helper()
    stream.call("terminal.attach", {"id": tid, "resumeKey": opened["resumeKey"]}, ticket)
    conn = stream.sock
    out = bytearray(stream.buf)
    for step in steps:
        if "send" in step:
            conn.sendall(step["send"].encode())
        elif "expect" in step:
            read_until(conn, out, step["expect"], step.get("timeout", 20))
        elif "resize" in step:
            cols, rows = step["resize"]
            control.call("terminal.resize", {"id": tid, "cols": cols, "rows": rows}, ticket)
        elif "eof" in step:
            read_to_eof(conn, out, step.get("timeout", 20))
    sys.stdout.write(bytes(out).decode("utf-8", "replace"))
    listed = control.call("terminal.list", {}, ticket)["terminals"]
    if any(t["id"] == tid for t in listed):
        control.call("terminal.close", {"id": tid}, ticket)


# ─── A minimal WebSocket client (RFC 6455), enough for one terminal ───

def ws_connect(path, cookie):
    raw = socket.create_connection((HOST, PORT), timeout=20)
    conn = TLS.wrap_socket(raw, server_hostname=HOST)
    key = base64.b64encode(os.urandom(16)).decode()
    conn.sendall((
        f"GET {path} HTTP/1.1\r\nHost: {HOST}:{PORT}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nOrigin: {ORIGIN}\r\nCookie: {cookie}\r\n\r\n"
    ).encode())
    head = b""
    while b"\r\n\r\n" not in head:
        chunk = conn.recv(4096)
        if not chunk:
            fail(f"WebSocket handshake: connection closed: {head!r}")
        head += chunk
    head, rest = head.split(b"\r\n\r\n", 1)
    if b" 101 " not in head.split(b"\r\n", 1)[0]:
        fail(f"WebSocket handshake refused: {head.decode(errors='replace')} {rest[:300]!r}")
    return conn, bytearray(rest)


def ws_send(conn, opcode, payload):
    mask = os.urandom(4)
    header = bytes([0x80 | opcode])
    n = len(payload)
    if n < 126:
        header += bytes([0x80 | n])
    elif n < 65536:
        header += bytes([0x80 | 126]) + struct.pack(">H", n)
    else:
        header += bytes([0x80 | 127]) + struct.pack(">Q", n)
    conn.sendall(header + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))


def ws_recv(conn, buf):
    """One frame: (opcode, payload), or (None, b'') when the socket closed."""
    def need(n):
        while len(buf) < n:
            chunk = conn.recv(65536)
            if not chunk:
                return False
            buf.extend(chunk)
        return True
    if not need(2):
        return None, b""
    opcode, length = buf[0] & 0x0F, buf[1] & 0x7F
    at = 2
    if length == 126:
        need(4)
        length, at = struct.unpack(">H", buf[2:4])[0], 4
    elif length == 127:
        need(10)
        length, at = struct.unpack(">Q", buf[2:10])[0], 10
    if not need(at + length):
        return None, b""
    payload = bytes(buf[at:at + length])
    del buf[:at + length]
    return opcode, payload


def drive_ws(name, tid, ticket, send, expect):
    with open(f"/root/setup-test-{name}.json") as f:
        session = json.load(f)
    conn, buf = ws_connect(f"{BASE_PATH}/terminals/{tid}/stream?ticket={ticket}", session["cookie"])
    out = bytearray()
    sent = False
    connected = time.time()
    deadline = connected + 30

    def type_once():
        nonlocal sent
        if not sent:
            ws_send(conn, 0x1, json.dumps({"type": "resize", "cols": COLS, "rows": ROWS}).encode())
            ws_send(conn, 0x2, send.encode())
            sent = True

    while expect.encode() not in out:
        if time.time() > deadline:
            fail(f"timed out waiting for {expect!r}", bytes(out))
        # Typing waits for the first frame (the terminal is attached), or
        # two seconds of silence from a shell with nothing to say yet.
        if not sent and time.time() - connected > 2:
            type_once()
        conn.settimeout(0.5)
        try:
            opcode, payload = ws_recv(conn, buf)
        except socket.timeout:
            continue
        if opcode is None or opcode == 0x8:
            fail(f"the WebSocket closed before {expect!r}: {payload!r}", bytes(out))
        if opcode == 0x2:
            out += payload
            type_once()
        elif opcode == 0x1:
            type_once()
        elif opcode == 0x9:
            ws_send(conn, 0xA, payload)
    ws_send(conn, 0x8, struct.pack(">H", 1000))
    sys.stdout.write(bytes(out).decode("utf-8", "replace"))


def main(argv):
    cmd, *rest = argv
    if cmd == "socket":
        user, password, mode, steps = rest
        drive_socket(user, password, mode, json.loads(steps))
    elif cmd == "ws":
        drive_ws(*rest)
    else:
        fail(f"unknown command {cmd}")


if __name__ == "__main__":
    main(sys.argv[1:])
