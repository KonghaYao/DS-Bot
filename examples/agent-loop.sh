#!/usr/bin/env bash
#
# Lightflow monitor / script-agent loop.
#
# This script polls the read-only task list and prints the pending agent tasks
# as JSON. It NEVER completes, approves, or rejects a task. Completion is left
# to a human or to an agent that has actually done the work and made a
# decision. The completion commands at the bottom are commented templates.
#
# Usage:
#   examples/agent-loop.sh
#   ONCE=1 examples/agent-loop.sh
#   INTERVAL=10 LIGHTFLOW_HOME=/tmp/lightflow-demo examples/agent-loop.sh
#
# Environment:
#   LIGHTFLOW_BIN   binary to run (default: lightflow)
#   LIGHTFLOW_HOME  data dir passed to every command (optional)
#   INTERVAL        seconds between polls (default: 5)
#   ONCE            set to 1 to poll once and exit
#
set -euo pipefail

BIN="${LIGHTFLOW_BIN:-lightflow}"
INTERVAL="${INTERVAL:-5}"
ONCE="${ONCE:-0}"

if ! command -v "$BIN" >/dev/null 2>&1; then
  printf 'error: lightflow binary not found: %s\n' "$BIN" >&2
  exit 1
fi

DATA_ARGS=()
if [[ -n "${LIGHTFLOW_HOME:-}" ]]; then
  DATA_ARGS=(--data-dir "$LIGHTFLOW_HOME")
fi

print_completion_template() {
  cat <<'TEMPLATE'
Inspect a task with:
  lightflow task show <task-id>

Completion templates (choose one, fill in real values, run it yourself):

  # Flags form. --output is a JSON file or - for stdin.
  lightflow task complete <task-id> \
    --decision approve \
    --summary "Reviewed the change; risk is low" \
    --actor "my-agent" \
    --output /tmp/lightflow-output.json

  # Reply envelope form. --reply is a JSON file or - for stdin.
  lightflow task complete <task-id> --reply - <<'JSON'
  {"decision":"approve","summary":"Reviewed the change; risk is low","output":{"risk":"low"},"actor":"my-agent"}
  JSON

This loop is read-only. It will not complete anything for you.
TEMPLATE
}

trap 'printf "\nstopped monitoring\n"; exit 0' INT TERM

while true; do
  tasks="$("$BIN" ${DATA_ARGS[@]+"${DATA_ARGS[@]}"} --json task list)"
  count="$(printf '%s' "$tasks" | grep -c '"task_id"' || true)"

  printf 'pending tasks: %s\n' "$count"
  if [[ "$count" != "0" ]]; then
    printf '%s\n' "$tasks"
    printf '\n'
    print_completion_template
  else
    printf 'nothing to do; sleeping %ss\n' "$INTERVAL"
  fi

  if [[ "$ONCE" == "1" ]]; then
    break
  fi
  sleep "$INTERVAL"
done
