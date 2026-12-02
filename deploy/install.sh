#!/usr/bin/env bash
# GetMeIn installer for a SHARED VPS (other websites keep running untouched).
# Run as root from inside the cloned repo:   bash deploy/install.sh
#  - Runs the store on 127.0.0.1:3010 with PM2
#  - Adds an Nginx site ONLY for getmein.shop / www.getmein.shop (works with aaPanel or plain Nginx)
#  - Never changes firewall, system Node.js, or other sites
set -euo pipefail

DOMAIN=getmein.shop
PORT=3010
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$APP_DIR"
say() { echo -e "\n\033[1;32m==> $*\033[0m"; }

# ---------- 1. Node.js 22 (without touching an existing system Node) ----------
NODE_BIN=""
if command -v node >/dev/null && [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ]; then
  NODE_BIN="$(command -v node)"
elif command -v node >/dev/null; then
  say "System Node $(node -v) is older than 22 — installing Node 22 privately via nvm (system Node untouched)"
  export NVM_DIR="$HOME/.nvm"
  [ -s "$NVM_DIR/nvm.sh" ] || curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.1/install.sh | bash
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh"
  nvm install 22 >/dev/null
  NODE_BIN="$(nvm which 22)"
else
  say "Installing Node.js 22"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
  NODE_BIN="$(command -v node)"
fi
NODE_DIR="$(dirname "$NODE_BIN")"
echo "$NODE_BIN" > .node-bin
say "Using Node $("$NODE_BIN" -v) at $NODE_BIN"

# ---------- 2. App dependencies + .env ----------
say "Installing app dependencies"
PATH="$NODE_DIR:$PATH" npm ci --omit=dev
mkdir -p data public/uploads

if [ ! -f .env ]; then
  cp .env.example .env
  ADMIN_PW="$(openssl rand -base64 12 | tr -d '/+=')"
  sed -i "s/^PORT=.*/PORT=$PORT/; s/^NODE_ENV=.*/NODE_ENV=production/" .env
  sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/; s/^ADMIN_PASSWORD=.*/ADMIN_PASSWORD=$ADMIN_PW/" .env
  say "Created .env  (admin login: admin@getmein.shop / $ADMIN_PW)"
else
  sed -i "s/^PORT=.*/PORT=$PORT/" .env
fi

if ss -ltn | grep -q ":$PORT "; then
  if ! (command -v pm2 >/dev/null && pm2 describe getmein >/dev/null 2>&1); then
    echo "Port $PORT is already used by another program. Edit PORT in this script and .env, then re-run."; exit 1
  fi
fi

# ---------- 3. PM2 ----------
if ! command -v pm2 >/dev/null; then
  say "Installing PM2"
  PATH="$NODE_DIR:$PATH" npm install -g pm2
  hash -r
fi
PM2="$(command -v pm2 || echo "$NODE_DIR/pm2")"
say "Starting store with PM2"
if "$PM2" describe getmein >/dev/null 2>&1; then
  "$PM2" restart getmein --update-env
else
  "$PM2" start server.js --name getmein --interpreter "$NODE_BIN" --cwd "$APP_DIR" --max-memory-restart 300M
fi
"$PM2" save
"$PM2" startup systemd -u root --hp /root >/dev/null 2>&1 || true

sleep 2
curl -fsS "http://127.0.0.1:$PORT/api/config" >/dev/null && echo "Store is answering on port $PORT ✔" \
  || { echo "Store did not start — check: $PM2 logs getmein"; exit 1; }

# ---------- 4. Self-signed origin certificate (for Cloudflare SSL mode 'Full') ----------
CERT_DIR=/etc/ssl/getmein
if [ ! -f "$CERT_DIR/origin.crt" ]; then
  mkdir -p "$CERT_DIR"
  openssl req -x509 -nodes -newkey rsa:2048 -days 3650 \
    -keyout "$CERT_DIR/origin.key" -out "$CERT_DIR/origin.crt" \
    -subj "/CN=$DOMAIN" -addext "subjectAltName=DNS:$DOMAIN,DNS:www.$DOMAIN" 2>/dev/null
  chmod 600 "$CERT_DIR/origin.key"
fi

# ---------- 5. Nginx site for getmein.shop only ----------
if [ -d /www/server/panel/vhost/nginx ]; then
  CONF=/www/server/panel/vhost/nginx/$DOMAIN.conf
  NGINX=/www/server/nginx/sbin/nginx
  say "aaPanel detected — adding $CONF"
else
  NGINX="$(command -v nginx || true)"
  [ -n "$NGINX" ] || { apt-get install -y nginx; NGINX="$(command -v nginx)"; }
  if [ -d /etc/nginx/sites-available ]; then CONF=/etc/nginx/sites-available/getmein; else CONF=/etc/nginx/conf.d/getmein.conf; fi
  say "Adding $CONF"
fi

[ -f "$CONF" ] && cp "$CONF" "$CONF.bak"
cat > "$CONF" <<NGINXCONF
# GetMeIn store — managed by deploy/install.sh
server {
    listen 80;
    listen 443 ssl;
    server_name $DOMAIN www.$DOMAIN;

    ssl_certificate     $CERT_DIR/origin.crt;
    ssl_certificate_key $CERT_DIR/origin.key;

    client_max_body_size 5m;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header CF-Connecting-IP \$http_cf_connecting_ip;
    }
}
NGINXCONF
if [ "$CONF" = /etc/nginx/sites-available/getmein ]; then ln -sf "$CONF" /etc/nginx/sites-enabled/getmein; fi

if "$NGINX" -t; then
  "$NGINX" -s reload
  say "Nginx reloaded ✔"
else
  echo "Nginx config test FAILED — removing GetMeIn config so other sites are not affected."
  rm -f "$CONF" /etc/nginx/sites-enabled/getmein
  [ -f "$CONF.bak" ] && mv "$CONF.bak" "$CONF"
  exit 1
fi

say "All done!"
echo "  Store:  https://$DOMAIN      Admin: https://$DOMAIN/admin"
echo "  Next:   nano $APP_DIR/.env   (add Razorpay keys, store phone/address), then: $PM2 restart getmein --update-env"
echo "  Cloudflare: SSL/TLS mode must be 'Full'."
