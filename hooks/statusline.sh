#!/bin/sh
# agy-cli-zh statusLine wrapper (compatible with minimal PATH)
set -e

if [ -n "$AGY_CLI_ZH_NESTED" ]; then
  exit 0
fi

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
ENTRY="$SCRIPT_DIR/../bin/agy-zh-cli.mjs"

NODE_BIN="$(command -v node 2>/dev/null || true)"
if [ -z "$NODE_BIN" ]; then
  for p in \
    /opt/homebrew/bin/node \
    /usr/local/bin/node \
    "$HOME/.local/bin/node" \
    "$HOME/.volta/bin/node" \
    "$HOME/.fnm/current/bin/node" \
    /usr/bin/node; do
    if [ -x "$p" ]; then
      NODE_BIN="$p"
      break
    fi
  done
fi

if [ -z "$NODE_BIN" ] && [ -d "$HOME/.nvm/versions/node" ]; then
  NODE_BIN="$(ls -1d "$HOME/.nvm/versions/node"/v*/bin/node 2>/dev/null | sort -V | tail -n 1 || true)"
fi

if [ -z "$NODE_BIN" ]; then
  printf 'agy-cli-zh: node not found\n'
  exit 0
fi

exec "$NODE_BIN" "$ENTRY" statusline
