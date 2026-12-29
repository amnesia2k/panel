#!/usr/bin/env python3
"""Drives the panel's setup API from inside the test server, for
run-setup-test.sh. Standard library only: the fixture has python3, nothing
else to install.

  setup-api.py login NAME USER PASSWORD [CLAIM_TOKEN]   prints the HTTP status
  setup-api.py status NAME                               prints auth/status JSON
  setup-api.py run NAME RECIPE INPUTS_JSON               plans, applies, waits: "<state> <job id>"
  setup-api.py undo NAME JOB                             undoes, waits: "<state> <job id>"
  setup-api.py state NAME RECIPE                         the recipe's state in the catalog
  setup-api.py job NAME JOB                              the job's state
  setup-api.py get NAME PATH                             GET an API path, print its data
  setup-api.py plan NAME RECIPE INPUTS_JSON              prints the plan JSON
  setup-api.py wait NAME JOB                             waits for a running job: "<state> <job id>"
  setup-api.py call NAME METHOD PATH [BODY_JSON]         any route: prints "<status> <data JSON>"
  setup-api.py noconfirm NAME METHOD PATH [BODY_JSON]     the same, never confirming the password
  setup-api.py raw NAME PATH                             GET a download: its bytes to stdout

NAME keeps one session per user (cookie, CSRF token, password for re-auth)
in /root/setup-test-NAME.json.
"""
import json
import ssl
import sys
import time
import urllib.error
import urllib.request

BASE = "https://127.0.0.1:8443/p-test/api/v1"
ORIGIN = "https://127.0.0.1:8443"
# The panel's certificate is self-signed; this runs on the server itself.
TLS = ssl._create_unverified_context()  # noqa: S323
# A job that installs Docker or upgrades every package can take minutes.
JOB_TIMEOUT_SECONDS = 900
REAUTH_REQUIRED = 1006


def state_path(name):
    return f"/root/setup-test-{name}.json"


def load(name):
    with open(state_path(name)) as f:
        return json.load(f)


def save(name, data):
    with open(state_path(name), "w") as f:
        json.dump(data, f)


def request(method, path, body=None, session=None):
    """Returns (HTTP status, response JSON, headers)."""
    headers = {"origin": ORIGIN}
    # Only with a body: Fastify answers 400 to a JSON content type with an
    # empty body, which a body-less POST or DELETE would otherwise send.
    if body is not None:
        headers["content-type"] = "application/json"
    if session:
        headers["cookie"] = session["cookie"]
        headers["x-csrf-token"] = session["csrf"]
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, context=TLS, timeout=60) as resp:
            return resp.status, json.loads(resp.read() or b"null"), resp.headers
    except urllib.error.HTTPError as err:
        return err.code, json.loads(err.read() or b"null"), err.headers


def login(name, user, password, token=None):
    body = {"username": user, "password": password}
    if token:
        body["claimToken"] = token
    status, payload, headers = request("POST", "/auth/login", body)
    if status == 200:
        cookie = headers.get("set-cookie", "").split(";", 1)[0]
        save(name, {"cookie": cookie, "csrf": payload["data"]["csrfToken"], "password": password,
                    "setupOnly": payload["data"]["setupOnly"]})
    print(status)


def call(name, method, path, body=None):
    """A session call that confirms the password once if the panel asks."""
    session = load(name)
    status, payload, _ = request(method, path, body, session)
    if status == 403 and payload and payload["data"].get("code") == REAUTH_REQUIRED:
        status, payload, _ = request("POST", "/auth/reauth", {"password": session["password"]}, session)
        if status != 200:
            fail(f"re-auth failed: {status} {payload}")
        status, payload, _ = request(method, path, body, session)
    return status, payload


def fail(message):
    print(message, file=sys.stderr)
    sys.exit(1)


def wait(name, job_id):
    deadline = time.time() + JOB_TIMEOUT_SECONDS
    while True:
        status, payload = call(name, "GET", f"/jobs/{job_id}")
        if status == 401 and load(name).get("setupOnly"):
            # Root's setup session ends when the admin account exists.
            print("logged-out", job_id)
            return
        if status != 200:
            fail(f"job {job_id}: {status} {payload}")
        job = payload["data"]["job"]
        if job["state"] != "running":
            break
        if time.time() > deadline:
            fail(f"job {job_id} still running after {JOB_TIMEOUT_SECONDS}s")
        time.sleep(2)
    if job["state"] != "succeeded":
        # Everything a person would need to see why, on stderr.
        for step in job["steps"]:
            print(f"  {step['state']:<11} {step['summary']}  {step.get('error', '')}  {step.get('hint', '')}",
                  file=sys.stderr)
        for line in payload["data"]["lines"][-30:]:
            print("  | " + line["text"], file=sys.stderr)
    print(job["state"], job_id)


def plan(name, recipe, inputs):
    status, payload = call(name, "POST", f"/recipes/{recipe}/plan", {"inputs": inputs})
    if status != 200:
        fail(f"plan {recipe}: {status} {payload}")
    return payload["data"]


def run(name, recipe, inputs):
    p = plan(name, recipe, inputs)
    if p["inputErrors"] or p.get("blocked"):
        fail(f"plan {recipe}: {p['inputErrors']} {p.get('blocked')}")
    if not p["changes"]:
        print("nothing-to-do -")
        return
    status, payload = call(name, "POST", f"/recipes/{recipe}/apply", {"inputs": inputs, "planHash": p["planHash"]})
    if status != 202:
        print(f"refused-{status} -")
        print(json.dumps(payload), file=sys.stderr)
        return
    wait(name, payload["data"]["job"]["id"])


def undo(name, job_id):
    status, payload = call(name, "POST", f"/jobs/{job_id}/undo", {})
    if status != 202:
        fail(f"undo {job_id}: {status} {payload}")
    wait(name, payload["data"]["job"]["id"])


def recipe_state(name, recipe):
    status, payload = call(name, "GET", "/recipes")
    if status != 200:
        fail(f"recipes: {status} {payload}")
    for r in payload["data"]["recipes"]:
        if r["id"] == recipe:
            print(r["state"])
            return
    fail(f"no recipe {recipe}")


def main(argv):
    cmd, name, *rest = argv
    if cmd == "login":
        login(name, *rest)
    elif cmd == "status":
        print(json.dumps(request("GET", "/auth/status")[1]["data"]))
    elif cmd == "run":
        run(name, rest[0], json.loads(rest[1]))
    elif cmd == "plan":
        print(json.dumps(plan(name, rest[0], json.loads(rest[1]))))
    elif cmd == "undo":
        undo(name, rest[0])
    elif cmd == "job":
        status, payload = call(name, "GET", f"/jobs/{rest[0]}")
        print(payload["data"]["job"]["state"] if status == 200 else f"http-{status}")
    elif cmd == "state":
        recipe_state(name, rest[0])
    elif cmd == "get":
        status, payload = call(name, "GET", rest[0])
        if status != 200:
            fail(f"GET {rest[0]}: {status} {payload}")
        print(json.dumps(payload["data"]))
    elif cmd == "wait":
        wait(name, rest[0])
    elif cmd == "call":
        body = json.loads(rest[2]) if len(rest) > 2 else None
        status, payload = call(name, rest[0], rest[1], body)
        print(status, json.dumps((payload or {}).get("data")))
    elif cmd == "raw":
        session = load(name)
        req = urllib.request.Request(BASE + rest[0], headers={"cookie": session["cookie"], "origin": ORIGIN})
        try:
            with urllib.request.urlopen(req, context=TLS, timeout=60) as resp:
                sys.stdout.buffer.write(resp.read())
        except urllib.error.HTTPError as err:
            fail(f"GET {rest[0]}: {err.code}")
    elif cmd == "noconfirm":
        body = json.loads(rest[2]) if len(rest) > 2 else None
        status, payload, _ = request(rest[0], rest[1], body, load(name))
        print(status, json.dumps((payload or {}).get("data")))
    else:
        fail(f"unknown command {cmd}")


if __name__ == "__main__":
    main(sys.argv[1:])
