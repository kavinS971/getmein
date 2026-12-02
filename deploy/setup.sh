#!/usr/bin/env bash
# One-time VPS setup for getmein.shop (Ubuntu 22.04/24.04). Run as root:
#   bash setup.sh <git-repo-url>
set -euo pipefail
REPO="${1:?Usage: bash setup.sh <git-repo-url>}"
APP_DIR=/var/www/getmein

apt-get update
apt-get install -y curl git nginx certbot python3-certbot-nginx ufw

# Node.js 22 LTS
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
npm install -g pm2

# App
if [ ! -d "$APP_DIR/.git" ]; then git clone "$REPO" "$APP_DIR"; fi
cd "$APP_DIR"
git pull
npm ci --omit=dev
mkdir -p data public/uploads
if [ ! -f .env ]; then
  cp .env.example .env
  sed -i "s/^NODE_ENV=.*/NODE_ENV=production/" .env
  sed -i "s/^SESSION_SECRET=.*/SESSION_SECRET=$(openssl rand -hex 32)/" .env
  sed -i "s/^ADMIN_PASSWORD=.*/ADMIN_PASSWORD=$(openssl rand -base64 12 | tr -d '/+=')/" .env
  echo ">>> Created $APP_DIR/.env — add your Razorpay keys there."
fi

pm2 start ecosystem.config.js || pm2 restart getmein
pm2 save
pm2 startup systemd -u root --hp /root | tail -1 | bash || true

# Nginx
cp deploy/nginx-getmein.conf /etc/nginx/sites-available/getmein
ln -sf /etc/nginx/sites-available/getmein /etc/nginx/sites-enabled/getmein
rm -f /etc/nginx/sites-enabled/default
nginx -t && systemctl reload nginx

# Firewall
ufw allow OpenSSH
ufw allow 'Nginx Full'
ufw --force enable

echo
echo "Done. Once getmein.shop DNS points to this server, enable HTTPS with:"
echo "  certbot --nginx -d getmein.shop -d www.getmein.shop"
