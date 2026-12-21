#!/bin/sh
# Production-like workloads the panel must not disturb: an Nginx site, Redis,
# and a custom app under systemd. Also an operator account in sudo.
set -eu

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

cat > /etc/systemd/system/shop-api.service <<'UNIT'
[Unit]
Description=Fixture app (python http.server)
After=network.target
[Service]
ExecStart=/usr/bin/python3 -m http.server 3000 --directory /var/www/shop
Restart=always
[Install]
WantedBy=multi-user.target
UNIT
systemctl enable nginx redis-server shop-api >/dev/null 2>&1

# The operator who will log in to the panel.
useradd --create-home --shell /bin/bash --groups sudo ops
echo 'ops:ops-test-password' | chpasswd
echo 'root:root-test-password' | chpasswd
