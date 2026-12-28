#!/bin/sh
# Sites test (Phase 4): real HTTPS sites on a real systemd server, with
# certificates from Pebble (Let's Encrypt's test server) instead of Let's
# Encrypt. Covers: a site with HTTPS, www and an extra domain sharing one
# certificate; the redirects; a login on the site; renewing now; adopting
# the fixture's own Nginx site (and undoing that); deleting a site.
#
#   BASE=ubuntu:24.04 sh installer/test/run-sites-test.sh dist/release/<v>/panel-<v>-linux-amd64.tar.gz
#
# Nothing in the product knows about Pebble: certbot reads the ACME server
# from /etc/letsencrypt/cli.ini, and Pebble's roots go in the system trust
# store, which is what certbot and the helper's HTTPS check both use.
# Pebble skips the challenge (PEBBLE_VA_ALWAYS_VALID), because the test
# names only resolve inside the container; certbot's nginx plugin still
# writes and removes its challenge configuration, and edits the vhost.
set -eu

TARBALL="${1:?usage: run-sites-test.sh <release tarball>}"
NAME=panel-sites-test
PEBBLE_NAME=panel-sites-pebble
PEBBLE=ghcr.io/letsencrypt/pebble@sha256:0c81f05db371f436c97fb894bd6d2ab8fc9c8e2ce40f8bef8a8e15941bcd75ef
case "${BASE:-debian:12}" in
  debian:12) BASE=debian:12@sha256:1d04200c2ece1d4d75a2a6f8e11ebce7d86a2ae28b34bb2c9cbb3ee9f4953e75 ;;
  debian:13) BASE=debian:13@sha256:db311a288aef4e4e0a3c2c1de9a948150774c7a16ac449fc117c899faff8902c ;;
  ubuntu:22.04) BASE=ubuntu:22.04@sha256:f8094bc50f643efc04935a4bc01e4050c7e117cfaefc6653c8215aa876f7762f ;;
  ubuntu:24.04) BASE=ubuntu:24.04@sha256:541f4bc68ba6724c7bbf055e3f8e9fd1be134f690a5521a22e7904249ed82f09 ;;
  *) echo "BASE must be debian:12, debian:13, ubuntu:22.04 or ubuntu:24.04" >&2; exit 1 ;;
esac
IMAGE="panel-install-test:$(echo "$BASE" | tr ':/@' '---' | cut -c1-40)"
cd "$(dirname "$0")/../.."

docker build -q --build-arg "BASE=$BASE" -f installer/test/systemd.Dockerfile -t "$IMAGE" . >/dev/null
docker rm -fv "$PEBBLE_NAME" "$NAME" >/dev/null 2>&1 || true
docker run -d --name "$NAME" --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
  --tmpfs /run --tmpfs /run/lock "$IMAGE" >/dev/null
# KEEP=1 leaves the containers running for debugging.
[ "${KEEP:-0}" = 1 ] || trap 'docker rm -fv "$PEBBLE_NAME" "$NAME" >/dev/null 2>&1 || true' EXIT
box() { docker exec "$NAME" "$@"; }
api() { box python3 /root/setup-api.py "$@"; }
check() {
  msg="$1"; shift
  if "$@"; then echo "$msg ✓"; else echo "$msg ✗"; exit 1; fi
}
applied() {
  out=$(api run "$1" "$2" "$3")
  case "$out" in
    "succeeded "*) echo "$2 applied ✓" >&2; echo "${out#succeeded }" ;;
    *) echo "$2: $out ✗" >&2; exit 1 ;;
  esac
}
# json EXPR: reads JSON on stdin, prints the Python expression over it (d).
json() { "${PYTHON:-python3}" -c "import json,sys; d=json.load(sys.stdin); print($1)" | tr -d "\r"; }
# get URL [CURL ARGS]: the body; every test name resolves to this server.
get() { url="$1"; shift; box curl -s --max-time 10 "$@" "$url" || true; }
# status URL [CURL ARGS]: the HTTP status and, for a redirect, where to.
status() { url="$1"; shift; box curl -s -o /dev/null --max-time 10 -w '%{http_code} %{redirect_url}' "$@" "$url" || true; }
# names DOMAIN: the names on the domain's certificate, sorted.
names() {
  box sh -c "openssl x509 -noout -ext subjectAltName -in /etc/letsencrypt/live/$1/cert.pem | grep -o 'DNS:[^,]*' | cut -c5- | sort | tr '\n' ' '"
}
serial() { box openssl x509 -noout -serial -in "/etc/letsencrypt/live/$1/cert.pem"; }

for _ in $(seq 1 60); do
  state=$(box systemctl is-system-running 2>/dev/null || true)
  case "$state" in running|degraded) break ;; esac
  sleep 1
done
echo "systemd: $state ($BASE)"

echo "== Pebble, trusted like Let's Encrypt"
# Pebble shares the server's network, so it is https://localhost:14000.
docker run -d --name "$PEBBLE_NAME" --network "container:$NAME" \
  -e PEBBLE_VA_ALWAYS_VALID=1 -e PEBBLE_VA_NOSLEEP=1 -e PEBBLE_WFE_NONCEREJECT=0 \
  "$PEBBLE" -config test/config/pebble-config.json >/dev/null
# Pebble's own address is signed by its test CA; the certificates it issues
# chain to a root it makes when it starts. Both must be trusted before the
# panel starts: Go reads the trust store once per process.
docker cp "$PEBBLE_NAME:/test/certs/pebble.minica.pem" - | docker cp - "$NAME:/usr/local/share/ca-certificates/"
box mv /usr/local/share/ca-certificates/pebble.minica.pem /usr/local/share/ca-certificates/pebble-minica.crt
for _ in $(seq 1 30); do
  box sh -c 'curl -sf --cacert /usr/local/share/ca-certificates/pebble-minica.crt https://localhost:15000/roots/0 > /usr/local/share/ca-certificates/pebble-root.crt' && break
  sleep 1
done
box update-ca-certificates >/dev/null 2>&1
check "Pebble answers and is trusted" box curl -sf -o /dev/null https://localhost:14000/dir
box sh -c 'printf "127.0.0.1 a.test www.a.test b.test c.test panel.test shop.example www.shop.example\n" >> /etc/hosts'

docker cp "$TARBALL" "$NAME:/root/panel.tar.gz"
docker cp installer/install.sh "$NAME:/root/install.sh"
docker cp installer/test/setup-api.py "$NAME:/root/setup-api.py"
SUM=$(sha256sum "$TARBALL" | cut -d' ' -f1)

echo "== install, admin account, web server"
box gpasswd --delete ops sudo >/dev/null
box bash /root/install.sh --yes --path /p-test --tarball /root/panel.tar.gz --sha256 "$SUM" >/tmp/panel-sites-install.txt
TOKEN=$(box cat /var/lib/panel/claim-token)
check "root logs in with the claim token" [ "$(api login root root root-test-password "$TOKEN")" = 200 ]
api run root admin-user '{"username":"admin1","password":"sites test password"}' >/dev/null
check "admin1 logs in" [ "$(api login admin admin1 'sites test password')" = 200 ]
for r in essentials web-server; do applied admin "$r" '{}' >/dev/null; done
box sh -c 'mkdir -p /etc/letsencrypt && echo "server = https://localhost:14000/dir" > /etc/letsencrypt/cli.ini'

echo "== an HTTPS site with www and an extra domain"
# The fixture's app (python http.server on port 3000) serves "<h1>shop</h1>".
SITE='{"domain":"a.test","https":true,"www":true,"aliases":"b.test","port":3000}'
applied admin site "$SITE" >/dev/null
check "https://a.test serves the app" [ "$(get https://a.test/)" = "<h1>shop</h1>" ]
check "one certificate has all three names" [ "$(names a.test)" = "a.test b.test www.a.test " ]
check "http goes to https" [ "$(status http://a.test/x)" = "301 https://a.test/x" ]
check "www goes to the main domain" [ "$(status https://www.a.test/x)" = "301 https://a.test/x" ]
check "the extra domain goes to the main domain" [ "$(status https://b.test/x)" = "301 https://a.test/x" ]
check "the file is the simple one, with certbot's HTTPS lines added" box sh -c 'grep -q "proxy_set_header Connection .upgrade.;" /etc/nginx/sites-available/a && grep -q "ssl_certificate /etc/letsencrypt/live/a.test/fullchain.pem; # managed by Certbot" /etc/nginx/sites-available/a'
check "certbot can renew it through the nginx plugin" box certbot renew --dry-run --cert-name a.test -q
check "planning it again changes nothing" [ "$(api run admin site "$SITE")" = "nothing-to-do -" ]

echo "== a login on the site"
LOCKED='{"domain":"a.test","https":true,"www":true,"aliases":"b.test","port":3000,"auth_user":"guest","auth_password":"open sesame 42"}'
applied admin site "$LOCKED" >/dev/null
check "without the password: 401" [ "$(status https://a.test/)" = "401 " ]
check "with it: the app" [ "$(get https://a.test/ -u 'guest:open sesame 42')" = "<h1>shop</h1>" ]
check "a wrong password: 401" [ "$(status https://a.test/ -u 'guest:nope')" = "401 " ]
check "the password file is the Nginx worker's, 0440" [ "$(box stat -c '%a %U' /etc/nginx/panel-auth/a.test.htpasswd)" = "440 www-data" ]
check "it holds a SHA-512 hash, not the password" box sh -c 'grep -qF "guest:\$6\$" /etc/nginx/panel-auth/a.test.htpasswd && ! grep -q sesame /etc/nginx/panel-auth/a.test.htpasswd'
check "renewals still get past the login" box certbot renew --dry-run --cert-name a.test -q
check "an empty password keeps the login as it is" [ "$(api run admin site "$(echo "$LOCKED" | sed 's/open sesame 42//')")" = "nothing-to-do -" ]
applied admin site "$SITE" >/dev/null
check "taking the login off opens it again" [ "$(get https://a.test/)" = "<h1>shop</h1>" ]
check "and deletes the password file" box test ! -e /etc/nginx/panel-auth/a.test.htpasswd

echo "== a site whose configuration was edited before applying"
# What the editor holds after the admin adds a line: no HTTPS, certbot adds it.
EDITED=$("${PYTHON:-python3}" -c 'import json; print(json.dumps({"domain":"c.test","https":True,"www":False,"port":3000,"custom_config":"server {\n    listen 80;\n    server_name c.test;\n\n    location / {\n        proxy_pass http://127.0.0.1:3000;\n        add_header X-Edited yes always;\n    }\n}"}))')
applied admin site "$EDITED" >/dev/null
check "https://c.test serves the app" [ "$(get https://c.test/)" = "<h1>shop</h1>" ]
check "with the added line" box sh -c 'curl -sI https://c.test/ | grep -qi "^x-edited: yes"'
check "and http goes to https" [ "$(status http://c.test/x)" = "301 https://c.test/x" ]
check "the same text again changes nothing" [ "$(api run admin site "$EDITED")" = "nothing-to-do -" ]
applied admin site-remove '{"domain":"c.test","delete_cert":true}' >/dev/null

echo "== the panel on a domain"
applied admin panel-domain '{"domain":"panel.test"}' >/dev/null
check "https://panel.test/p-test/ answers" [ "$(status https://panel.test/p-test/api/v1/liveness | cut -c1-3)" = 200 ]
check "http only redirects, the panel isn't served over it" [ "$(status http://panel.test/p-test/api/v1/liveness)" = "301 https://panel.test/p-test/api/v1/liveness" ]
check "other paths are 404" [ "$(status https://panel.test/ | cut -c1-3)" = 404 ]
check "certbot never edited the panel's file" box sh -c '! grep -q "managed by Certbot" /etc/nginx/sites-available/panel'
check "planning it again changes nothing" [ "$(api run admin panel-domain '{"domain":"panel.test"}')" = "nothing-to-do -" ]
applied admin site-remove '{"domain":"panel.test","delete_cert":true}' >/dev/null

echo "== renew now"
BEFORE=$(serial a.test)
applied admin site-renew '{"domain":"a.test"}' >/dev/null
check "the certificate is a new one" [ "$(serial a.test)" != "$BEFORE" ]
check "the site still serves" [ "$(get https://a.test/)" = "<h1>shop</h1>" ]

echo "== adopt a site the panel didn't make"
SHOP='{"domain":"shop.example","https":true,"www":false,"port":3000}'
check "it is refused without replace_existing" sh -c "docker exec $NAME python3 /root/setup-api.py plan admin site '$SHOP' | grep -q \"wasn't made by the panel\""
check "the list shows it as not the panel's" [ "$(api get admin /sites | json '[s["managed"] for s in d["sites"] if "shop.example" in s["names"]]')" = "[False]" ]
ADOPT=$(applied admin site '{"domain":"shop.example","https":true,"www":false,"port":3000,"replace_existing":true}')
check "https://shop.example serves the app" [ "$(get https://shop.example/)" = "<h1>shop</h1>" ]
# The site's file name is "shop", the old file's own: it is replaced in place.
check "the file is now the panel's" box grep -q '^# panel-site: ' /etc/nginx/sites-available/shop
check "undoing it brings the old site back" [ "$(api undo admin "$ADOPT" | cut -d' ' -f1)" = succeeded ]
check "the old link is back" box test -L /etc/nginx/sites-enabled/shop
check "it serves on 8080 again" [ "$(get http://shop.example:8080/)" = "<h1>shop</h1>" ]

echo "== delete"
applied admin site-remove '{"domain":"a.test","delete_cert":true}' >/dev/null
check "a.test isn't served" [ "$(status https://a.test/ | cut -c1-3)" != 200 ]
check "its certificate is gone" box test ! -e /etc/letsencrypt/live/a.test
check "Nginx's configuration is valid" box nginx -t -q

echo "== uninstall"
box panelctl uninstall --yes >/dev/null
check "the panel is gone" box test ! -e /opt/panel
echo "PASS"
