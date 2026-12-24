#!/bin/sh
# Install the web packages if they are missing or the lock file changed. Sourced by run.sh and test.sh.
if ! command -v npm >/dev/null 2>&1; then
  echo "Node.js 22 or newer is needed: https://nodejs.org" >&2
  exit 1
fi
mkdir -p .cache
if [ ! -d web/node_modules ] || ! cmp -s web/package-lock.json .cache/installed-lock.json; then
  echo "Installing web packages..."
  (cd web && npm ci --no-audit --no-fund --cache ../.cache/npm) || exit 1
  cp web/package-lock.json .cache/installed-lock.json
fi
