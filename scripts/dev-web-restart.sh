#!/bin/sh
# Restart the local web host DS Bot is developed in (app/dev-web.mjs).
#
# The web UI is app/ui/dist, built by Vite from ds-bot/src/client, and the host
# loads ds-bot's host code at start, so a client change needs `cd app && npm run build`
# and a host start. This script does the restart itself: it stops the launcher and
# its host on DS_BOT_PORT (default 56800), starts a fresh detached launcher, and
# reports whether the launch URL changed (the URL lives in .local-data/web.log).
#
#   scripts/dev-web-restart.sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
PORT=${DS_BOT_PORT:-56800}
DATA=${DS_BOT_DATA:-$ROOT/.local-data}
LOG=$DATA/web.log
mkdir -p "$DATA"

url_hash() {
  sed -n 's/^URL: //p' "$LOG" 2>/dev/null | head -1 | shasum | cut -d' ' -f1
}

BEFORE=$(url_hash)

HOST_PID=$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -1 || true)
if [ -n "${HOST_PID:-}" ]; then
  LAUNCHER_PID=$(ps -o ppid= -p "$HOST_PID" 2>/dev/null | tr -d ' ' || true)
  echo "stopping host $HOST_PID (launcher ${LAUNCHER_PID:-none})"
  [ -n "${LAUNCHER_PID:-}" ] && kill "$LAUNCHER_PID" 2>/dev/null || true
  kill "$HOST_PID" 2>/dev/null || true
  i=0
  while [ "$i" -lt 20 ] && lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t >/dev/null 2>&1; do
    sleep 0.25
    i=$((i + 1))
  done
else
  echo "no host on port $PORT"
fi

NODE=${NODE:-$(command -v node)}
if [ -z "${NODE:-}" ]; then
  echo "node is not on PATH; set NODE=/path/to/node" >&2
  exit 1
fi

: > "$LOG"
cd "$ROOT"
nohup "$NODE" "$ROOT/app/dev-web.mjs" >> "$LOG" 2>&1 &
LAUNCHER=$!
echo "started launcher $LAUNCHER"

i=0
while [ "$i" -lt 60 ]; do
  if lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t >/dev/null 2>&1; then break; fi
  sleep 0.5
  i=$((i + 1))
done

if ! lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t >/dev/null 2>&1; then
  echo "the host did not come up on port $PORT; see $LOG" >&2
  exit 1
fi

AFTER=$(url_hash)
URL=$(sed -n 's/^URL: //p' "$LOG" 2>/dev/null | head -1)
# The launch token is per process, so the URL changes on every restart. Open the new
# one straight away: that both lands the browser on the fresh UI and refreshes the
# signed auth cookie, so nobody has to read the token out of the log.
if [ -n "${URL:-}" ] && command -v open >/dev/null 2>&1; then
  open "$URL" >/dev/null 2>&1 || true
  OPENED=1
else
  OPENED=0
fi
CHANGED=0
[ -n "${BEFORE:-}" ] && [ "$BEFORE" != "$AFTER" ] && CHANGED=1
NEW_HOST=$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -1)
# One machine-readable line per restart, so the next turn can confirm the loop
# without reading a token out of the log.
{
  echo "time=$(date '+%Y-%m-%dT%H:%M:%S%z')"
  echo "port=$PORT"
  echo "old_host=${HOST_PID:-none}"
  echo "old_launcher=${LAUNCHER_PID:-none}"
  echo "new_host=${NEW_HOST:-none}"
  echo "url_changed=$CHANGED"
  echo "browser_opened=$OPENED"
} > "$DATA/restart-last.log"

if [ "$OPENED" = 1 ]; then
  echo "up on port $PORT; opened the new launch URL in the browser"
elif [ "$CHANGED" = 1 ]; then
  echo "up on port $PORT; the launch URL changed — open it from $LOG"
else
  echo "up on port $PORT; the launch URL is unchanged — reload the open tab"
fi
