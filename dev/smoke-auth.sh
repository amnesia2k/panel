#!/bin/sh
# End-to-end login check against the dev container (dev/compose.yaml).
# Uses the dev-only accounts created by dev/entrypoint.sh. Run from the repo
# root after `docker compose -f dev/compose.yaml up -d --build`.
set -eu

BASE="${BASE:-http://127.0.0.1:8443/panel/api/v1}"
ORIGIN="${ORIGIN:-http://127.0.0.1:8443}"
JAR="$(mktemp)"
trap 'rm -f "$JAR"' EXIT

step() { printf '\n== %s\n' "$1"; }
post() { # path json [csrf]
  curl -s -b "$JAR" -c "$JAR" -H 'content-type: application/json' -H "origin: $ORIGIN" \
    ${3:+-H "x-csrf-token: $3"} -d "$2" "$BASE$1"
}
get() { curl -s -b "$JAR" -c "$JAR" "$BASE$1"; }
field() { sed -n "s/.*\"$1\":\"\\([^\"]*\\)\".*/\\1/p"; }

step "status (unclaimed on a fresh container)"
get /auth/status

step "login without a claim token -> 1005"
post /auth/login '{"username":"alice","password":"alice-dev-password"}'

TOKEN="$(docker compose -f dev/compose.yaml exec -T panel cat /var/lib/panel/claim-token 2>/dev/null || true)"
step "claim as alice"
LOGIN="$(post /auth/login "{\"username\":\"alice\",\"password\":\"alice-dev-password\",\"claimToken\":\"$TOKEN\"}")"
echo "$LOGIN"
CSRF="$(echo "$LOGIN" | field csrfToken)"

step "session"
get /auth/session

step "cross-site POST -> 1008"
curl -s -b "$JAR" -H 'content-type: application/json' -H 'origin: https://evil.example' \
  -H "x-csrf-token: $CSRF" -d '{"password":"x"}' "$BASE/auth/reauth"

step "reauth without the CSRF header -> 1008"
post /auth/reauth '{"password":"alice-dev-password"}'

step "reauth with the CSRF header"
post /auth/reauth '{"password":"alice-dev-password"}' "$CSRF"

step "unknown field -> 400"
post /auth/reauth '{"password":"x","admin":true}' "$CSRF"

step "logout, then session -> 1001"
post /auth/logout '{}' "$CSRF"
get /auth/session

step "root after the claim -> 1007"
post /auth/login '{"username":"root","password":"root-dev-password"}'

step "bob (viewer)"
post /auth/login '{"username":"bob","password":"bob-dev-password"}'

step "six wrong passwords for alice, then the right one -> 9001"
for _ in 1 2 3 4 5 6; do post /auth/login '{"username":"alice","password":"wrong"}' >/dev/null; done
post /auth/login '{"username":"alice","password":"alice-dev-password"}'
echo
