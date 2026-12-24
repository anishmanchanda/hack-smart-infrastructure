#!/bin/sh
# Serve the demo on http://localhost:$PORT (default 8000).
set -e
cd "$(dirname "$0")"
. ./setup-web.sh
if [ ! -f web/dist/index.html ] || [ -n "$(find web/src web/public web/index.html web/vite.config.ts -newer web/dist/index.html)" ]; then
  (cd web && npm run --silent build)
fi
echo "Blind Leak: http://localhost:${PORT:-8000}"
cd web
exec node_modules/.bin/vite preview --port "${PORT:-8000}" --strictPort
