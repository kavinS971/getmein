#!/usr/bin/env bash
# Pull latest code and restart the store. Run on the VPS:  bash deploy/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."
NODE_BIN="$(cat .node-bin 2>/dev/null || command -v node)"
git pull
PATH="$(dirname "$NODE_BIN"):$PATH" npm ci --omit=dev
pm2 restart getmein --update-env
echo "Updated ✔"
