#!/bin/sh
# Restart the local web host DS Bot is developed in (app/dev-web.mjs).
#
# Changes under ds-bot/ hot-reload through DSH's HMR, and the UI is app/ui/dist,
# served from disk per request: a client change needs `cd app && npm run build` and
# a browser refresh. This script is for a change to the launcher itself
# (app/dev-web.mjs, app/src/host.mjs), or when DSH reports `restart required`.
#
# The launch token is created per host process, so the URL changes on every
# restart; this script opens the new one in the browser itself.
#
#   scripts/dev-web-restart.sh
set -u

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
PORT=${DS_BOT_PORT:-56800}
DATA=${DS_BOT_DATA:-$ROOT/.local-data}
LOG=$DATA/web.log
STAMP=$(date '+%Y%m%d-%H%M%S')
mkdir -p "$DATA"

url_hash() {
  sed -n 's/^URL: //p' "$LOG" 2>/dev/null | head -1 | shasum | cut -d' ' -f1
}
host_pid() {
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN -t 2>/dev/null | head -1
}
port_up() {
  [ -n "$(host_pid)" ]
}

BEFORE=$(url_hash)
OLD_HOST=$(host_pid || true)
OLD_LAUNCHER=""
[ -n "${OLD_HOST:-}" ] && OLD_LAUNCHER=$(ps -o ppid= -p "$OLD_HOST" 2>/dev/null | tr -d ' ' || true)

# Keep the previous run's output: a host that dies just after a restart leaves its
# reason there, not in the log the next start truncates.
[ -f "$LOG" ] && cp "$LOG" "$DATA/web.prev.log" 2>/dev/null || true

stop_old() {
  if [ -n "${OLD_HOST:-}" ]; then
    echo "stopping host $OLD_HOST (launcher ${OLD_LAUNCHER:-none})"
    [ -n "${OLD_LAUNCHER:-}" ] && kill "$OLD_LAUNCHER" 2>/dev/null || true
    kill "$OLD_HOST" 2>/dev/null || true
    i=0
    while [ "$i" -lt 40 ] && kill -0 "$OLD_HOST" 2>/dev/null; do
      sleep 0.25
      i=$((i + 1))
    done
  else
    echo "no host on port $PORT"
  fi
}

NODE=${NODE:-$(command -v node || true)}
if [ -z "${NODE:-}" ]; then
  echo "node is not on PATH; set NODE=/path/to/node" >&2
  exit 1
fi

start_new() {
  : > "$LOG"
  cd "$ROOT" || exit 1
  nohup "$NODE" "$ROOT/app/dev-web.mjs" >> "$LOG" 2>&1 &
  echo $!
}

wait_up() {
  i=0
  while [ "$i" -lt 80 ]; do
    port_up && return 0
    sleep 0.5
    i=$((i + 1))
  done
  return 1
}

stop_old
LAUNCHER=$(start_new)
STARTED=0
if wait_up; then STARTED=1; fi
if [ "$STARTED" = 0 ]; then
  # One retry: the first host can lose a start race against the old one.
  echo "first start did not come up; retrying"
  NEW_HOST=$(host_pid || true)
  [ -n "${NEW_HOST:-}" ] && kill "$NEW_HOST" 2>/dev/null || true
  kill "$LAUNCHER" 2>/dev/null || true
  sleep 1
  LAUNCHER=$(start_new)
  if wait_up; then STARTED=1; fi
fi

CHANGED=0
OPENED=0
NEW_HOST=$(host_pid || true)
AFTER=$(url_hash)
[ -n "${BEFORE:-}" ] && [ "$BEFORE" != "$AFTER" ] && CHANGED=1

if [ "$STARTED" = 1 ]; then
  # Hold through the window in which a stale lock or a crashed child shows up,
  # then re-check the port instead of trusting the first listen.
  sleep 6
  if ! port_up; then
    STARTED=0
    NEW_HOST=""
  fi
fi

URL=$(sed -n 's/^URL: //p' "$LOG" 2>/dev/null | head -1)
if [ "$STARTED" = 1 ] && [ -n "${URL:-}" ] && command -v open >/dev/null 2>&1; then
  open "$URL" >/dev/null 2>&1 && OPENED=1 || OPENED=0
fi

cp "$LOG" "$DATA/web.$STAMP.log" 2>/dev/null || true

{
  echo "time=$(date '+%Y-%m-%dT%H:%M:%S%z')"
  echo "port=$PORT"
  echo "old_host=${OLD_HOST:-none}"
  echo "old_launcher=${OLD_LAUNCHER:-none}"
  echo "new_host=${NEW_HOST:-none}"
  echo "started=$STARTED"
  echo "url_changed=$CHANGED"
  echo "browser_opened=$OPENED"
  echo "log=$DATA/web.$STAMP.log"
} > "$DATA/restart-last.log"

if [ "$STARTED" != 1 ]; then
  echo "the host did not stay up on port $PORT; see $DATA/web.$STAMP.log" >&2
  exit 1
fi
if [ "$OPENED" = 1 ]; then
  echo "up on port $PORT; opened the new launch URL in the browser"
elif [ "$CHANGED" = 1 ]; then
  echo "up on port $PORT; the launch URL changed — open it from $LOG"
else
  echo "up on port $PORT; the launch URL is unchanged — reload the open tab"
fi
