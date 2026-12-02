#!/usr/bin/env bash
# Pull latest code and restart. Run on the VPS: bash /var/www/getmein/deploy/update.sh
set -euo pipefail
cd /var/www/getmein
git pull
npm ci --omit=dev
pm2 restart getmein
echo "Updated."
