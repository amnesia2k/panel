#!/bin/sh
# Production-like workloads on a throwaway VM (a CI runner), for the install
# test with TARGET=local: Nginx with a site, Postgres, Redis, three Docker
# containers, and a PM2 app. Also an operator account in sudo.
#
#   sudo sh installer/test/fixture-vm.sh /path/to/pm2
#
# Never run this on a real server: it installs packages and sets passwords.
set -eu

PM2_BIN="${1:?usage: fixture-vm.sh <path to pm2>}"
export DEBIAN_FRONTEND=noninteractive

apt-get update -q
apt-get install -y -q --no-install-recommends nginx postgresql redis-server

mkdir -p /var/www/shop
echo '<h1>shop</h1>' > /var/www/shop/index.html
cat > /etc/nginx/sites-available/shop <<'NGINX'
server {
  listen 8080;
  server_name shop.example;
  root /var/www/shop;
}
NGINX
ln -sf /etc/nginx/sites-available/shop /etc/nginx/sites-enabled/shop
systemctl enable --now nginx postgresql redis-server >/dev/null 2>&1
systemctl reload nginx

# Three containers with restart policies, as a Docker host would have.
docker run -d -q --name fx-web --restart unless-stopped -p 8081:80 nginx:1.27-alpine >/dev/null
docker run -d -q --name fx-cache --restart unless-stopped redis:7-alpine >/dev/null
docker run -d -q --name fx-worker --restart unless-stopped busybox:1.36 sleep 1000000 >/dev/null

# A Node app under PM2, owned by root like many single-user VPS setups.
ln -sf "$PM2_BIN" /usr/local/bin/pm2
mkdir -p /opt/fixture-app
cat > /opt/fixture-app/app.js <<'JS'
require("http").createServer((_, res) => res.end("ok")).listen(3001);
JS
PM2_HOME=/root/.pm2 pm2 start /opt/fixture-app/app.js --name shop-worker >/dev/null

# The operator who will log in to the panel, and a root password for the
# "root is refused after the claim" checks.
id ops >/dev/null 2>&1 || useradd --create-home --shell /bin/bash --groups sudo ops
echo 'ops:ops-test-password' | chpasswd
echo 'root:root-test-password' | chpasswd
echo "fixture ready"
