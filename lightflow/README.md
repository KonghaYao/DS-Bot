# Lightflow

Lightflow is a local, single-process, SQLite-backed YAML DAG workflow daemon,
implemented in TypeScript on [Bun](https://bun.sh). It stores immutable workflow versions, pins a version for every run, and
exposes agent work as tasks that a person or a scripted agent completes over
HTTP or the CLI.

There is no scheduler service, no model runtime, and no push transport. The
daemon is one foreground process, the UI is one embedded HTML file, and
anything that reacts to changes does so by polling.

> New in 0.5.0: fixed-count `loop` nodes and `agent` modes `board` / `subagent`.
> See the [Loop and Agent Board guide](docs/loop-and-board.md).

## Requirements

- Bun 1.4 or newer to build from source (prebuilt binaries need no runtime)
- A Unix-like system for the daemon lock and detached background process
  (macOS and Linux are supported)

## Installation

Prebuilt binaries are published on
[GitHub Releases](https://github.com/KonghaYao/lightflow/releases). Each
archive contains one executable named `lightflow`.

| Asset | Platform |
| --- | --- |
| `lightflow-0.5.0-aarch64-apple-darwin.tar.gz` | macOS, Apple Silicon |
| `lightflow-0.5.0-aarch64-unknown-linux-gnu.tar.gz` | Linux, arm64 |
| `lightflow-0.5.0-x86_64-unknown-linux-gnu.tar.gz` | Linux, x86_64 |

macOS prebuilt binaries are provided for Apple Silicon (arm64); Intel Macs can
build from source with Bun.

### mise

mise installs the prebuilt binary from GitHub Releases:

```bash
mise use -g github:KonghaYao/lightflow@0.5.0
lightflow --version
```

Use the same version in a project `mise.toml`:

```toml
[tools]
lightflow = "github:KonghaYao/lightflow@0.5.0"
```

The Linux assets are compiled with Bun's cross-compilation support and run on
glibc-based distributions without a local Bun install.

### Manual download

Download the archive for the target and `SHA256SUMS` from the same release,
verify the checksum, and unpack:

```bash
VERSION=0.5.0
TARGET=aarch64-apple-darwin
BASE="https://github.com/KonghaYao/lightflow/releases/download/v${VERSION}"

curl -LO "${BASE}/lightflow-${VERSION}-${TARGET}.tar.gz"
curl -LO "${BASE}/SHA256SUMS"

# macOS
shasum -a 256 -c --ignore-missing SHA256SUMS
# Linux
sha256sum --check --ignore-missing SHA256SUMS

tar -xzf "lightflow-${VERSION}-${TARGET}.tar.gz"
./lightflow --version
```

Move the extracted `lightflow` onto `PATH` to use the commands below. To
build from source instead, see [Build and test](#build-and-test).

## Build and test

```bash
cd ts
bun install
bun test
bunx tsc --noEmit
bun run build          # writes ts/dist/lightflow
```

The build writes `ts/dist/lightflow`. It is not installed on `PATH`. Invoke it
by path:

```bash
./ts/dist/lightflow --help
```

or add the build directory to `PATH`:

```bash
export PATH="$PWD/ts/dist:$PATH"
lightflow --help
```

The Quickstart and CLI examples below assume the second option. If you keep
your `PATH` unchanged, replace `lightflow` with `./ts/dist/lightflow` in those
commands. `examples/agent-loop.sh` also looks for `lightflow` on `PATH`; set
`LIGHTFLOW_BIN=./ts/dist/lightflow` when running it without the `PATH` change.

For development without compiling, run `cd ts && bun run dev -- --help`.

## Quickstart

Start the daemon in the foreground. Logs go to stderr.

```bash
lightflow serve
# or with an isolated data directory and an ephemeral port:
lightflow serve --data-dir /tmp/lightflow-demo --port 0
```

The second form writes the actual bound port to
`/tmp/lightflow-demo/daemon.json`. In another terminal, point the CLI at the
same data directory. The CLI starts a detached daemon when none is running,
unless `--no-start` is given.

```bash
export LIGHTFLOW_HOME=/tmp/lightflow-demo

lightflow workflow define examples/review.yaml
lightflow workflow list
lightflow workflow run review-pr --input - <<'JSON'
{"repo":"acme/api","pr":42}
JSON

lightflow task list
# copy task ids from the list
lightflow task show <review-api-task-id>
lightflow task complete <review-api-task-id> \
  --decision approve \
  --summary "API changes look safe" \
  --actor "review-agent" \
  --output - <<'JSON'
{"risk":"low"}
JSON

lightflow task complete <review-ui-task-id> \
  --decision approve \
  --summary "UI changes look safe" \
  --actor "review-agent" \
  --output - <<'JSON'
{"risk":"low"}
JSON

# both reviews passed, so the join is satisfied and sign-off is waiting
lightflow task list
lightflow task complete <signoff-task-id> \
  --decision approve \
  --summary "Both reviews passed; ship it" \
  --actor "release-agent" \
  --output - <<'JSON'
{"verdict":"ship"}
JSON

# the final cooldown node waits 30 seconds
sleep 31
lightflow run list
lightflow run show <run-id>
lightflow status
lightflow stop
```

`examples/review.yaml` has two parallel reviews, a `join`, a sign-off agent,
and a 30-second delay. One completion is not enough to finish the run: after
both reviews pass, the sign-off task appears; after sign-off, the run stays
`running` until the delay expires. Nodes that are not agents (`start`, `merge`,
`cooldown`) never appear in `task list`.

Open `http://127.0.0.1:8787/` (or the port from `daemon.json`) for the
read-only UI.

### Data directory

| Path | Purpose |
| --- | --- |
| `<data-dir>/lightflow.db` | SQLite database (WAL) |
| `<data-dir>/daemon.json` | Runtime file with pid, host, port, version, start time |
| `<data-dir>/daemon.lock` | `flock` lock that allows one daemon per data dir |
| `<data-dir>/daemon.log` | stdout/stderr of a daemon started by the CLI or lib |

Defaults and overrides:

- Data dir: `~/.lightflow`, or `LIGHTFLOW_HOME`, or `--data-dir`
- Port: `8787`, or `LIGHTFLOW_PORT`, or `--port` (`0` selects a free port)
- Host: always `127.0.0.1`

## CLI

```text
lightflow [--json] [--no-start] [--data-dir PATH] [--port PORT] <command>

lightflow serve [--data-dir PATH] [--port PORT]
lightflow status
lightflow stop

lightflow workflow list
lightflow workflow show <name> [--version N] [--yaml]
lightflow workflow versions <name>
lightflow workflow define <file|->
lightflow workflow run <name> [--version N] [--input <file|->]

lightflow run list [--workflow NAME] [--status running|succeeded|failed|cancelled]
lightflow run show <run-id>
lightflow run cancel <run-id>
lightflow run watch <run-id> [--interval-ms MS] [--skip-initial-waiting]

lightflow task list [--workflow NAME] [--run RUN_ID]
lightflow task show <task-id>
lightflow task complete <task-id> --decision approve|reject --summary TEXT [--content <file|->] [--output <file|->] [--actor NAME]
lightflow task complete <task-id> --reply <file|->
```

Behavior:

- `workflow`, `run`, and `task` commands reuse a healthy daemon for the data
  dir or auto-start one. `--no-start` turns auto-start off and connects only
  to an existing daemon.
- `serve`, `status`, and `stop` never auto-start a daemon.
- `--json` forces JSON. Without it, output is JSON when stdout is not a TTY
  and tables when it is. User data goes to stdout; errors and hints go to
  stderr.
- Errors in JSON mode are printed to stderr as JSON and the process exits
  non-zero.
- Exit codes: `0` success, `1` runtime error, `2` clap usage error.
- `workflow show --yaml` prints only the stored YAML.
- `task complete --reply` is mutually exclusive with `--decision`,
  `--summary`, `--content`, `--output`, and `--actor`.
- `--input -`, `--content -`, `--output -`, and `--reply -` read stdin.
  `--output -` and `--content -` cannot both read stdin; use `--reply -` with
  both fields in the JSON envelope instead.
- `task complete --content` attaches optional free-form completion text. It is
  trimmed, must be at most 50,000 characters, and is stored on the completed
  node: `task show` exposes it as `completion.content`, `run show` exposes it
  as `nodes[].content`, and downstream agent tasks see it as
  `upstream[<node>].content`. The full text is not inlined into events or
  `run watch` lines; read the node row through `task show` or `run show`.
- `run watch` is read-only: it polls `GET /api/runs/{id}` and writes compact
  NDJSON to stdout (one object per line, flushed per line). It prints only
  status changes, and exits `0` once the run reaches `succeeded`, `failed`, or
  `cancelled`. `--interval-ms` defaults to `1000` and must be at least `100`.
  `--skip-initial-waiting` suppresses the initial `task_waiting` lines for
  agent tasks that were already waiting when the watch started; tasks that
  start waiting after the watch began are still reported.

### CLI examples

```bash
# Define from stdin and find the assigned version.
cat examples/review.yaml | lightflow --json workflow define -

# Show the latest version, a specific version, or only its YAML.
lightflow workflow show review-pr
lightflow workflow show review-pr --version 1
lightflow workflow show review-pr --version 1 --yaml

# Pin version 1 for a run.
lightflow --json workflow run review-pr --version 1 --input run-input.json

# Complete with a reply envelope read from stdin.
# The optional `content` field is free-form completion text (trimmed, at most
# 50,000 characters); it is stored on the node and shown to downstream tasks.
lightflow task complete "$TASK_ID" --reply - <<'JSON'
{"decision":"approve","summary":"LGTM","output":{"risk":"low"},"content":"Reviewed the API diff; no blockers.","actor":"review-agent"}
JSON

# Or attach content with a flag. Use a file (not `-`) when --output reads stdin.
lightflow task complete "$TASK_ID" \
  --decision approve \
  --summary "LGTM" \
  --output reply.json \
  --content notes.md

# Cancel a run that is still running.
lightflow run cancel "$RUN_ID"
```

### Watching a run

`run watch` follows one run until it reaches a terminal state (`succeeded`,
`failed`, or `cancelled`) and then exits `0`. It only calls
`GET /api/runs/{run_id}`; it never approves, rejects, cancels, or otherwise
mutates a run. The first poll prints one `snapshot` line, one `node` line per
node, and then one `task_waiting` line for each agent node that is already
waiting. Later polls print a line only when a node status or the run status
changes. Each line is compact JSON followed by a newline and an immediate
flush, so a pipe or monitor sees it without waiting for the process to exit.
`--interval-ms` defaults to `1000` and must be at least `100`.

Use `--skip-initial-waiting` when reconnecting to a run (for example after an
agent restart): it suppresses the `task_waiting` lines for agent tasks that
were already waiting in the first snapshot, so the same batch of tasks is not
announced again. Find those tasks explicitly with
`lightflow task list --run "$RUN_ID"`. The flag only affects the first
snapshot: a task that enters `waiting` after the watch starts still produces
its `task_waiting` line, and `snapshot`, `node`, and `run` lines are
unchanged. Without the flag the default remains to report every agent task
that is already waiting on the first poll, which is what a late-attaching
agent needs to discover pending work.

```bash
# Reconnect without re-announcing tasks that were already waiting.
lightflow run watch "$RUN_ID" --interval-ms 1000 --skip-initial-waiting

# Recover the pending tasks the watch intentionally stayed quiet about.
lightflow --json task list --run "$RUN_ID"
```

| `type` | Fields |
| --- | --- |
| `snapshot` | `run_id`, `workflow`, `workflow_version`, `status`, `progress` |
| `node` | `run_id`, `node_id`, `task_id`, `node_type`, `title`, `status`, `previous`, `decision`, `summary`, `actor`, `completed_at` |
| `task_waiting` | `run_id`, `task_id`, `node_id`, `title`, `waiting_since` |
| `run` | `run_id`, `status`, `progress`, `ended_at`, `error` |

The schema is fixed: every listed key is present in every line of that type,
and nullable values are `null` rather than omitted. `previous` is `null` in the
first snapshot and otherwise holds the node's prior status. `task_waiting` is
emitted only for `agent` nodes entering `waiting`; `delay` nodes also use the
`waiting` status but are reported as `node` lines, so a monitor is never sent
to a task that `task show` cannot resolve. A terminal `run` line is always the
last line.

Sample lines for each event type (node lines omitted):

```jsonl
{"type":"snapshot","run_id":"01a2227a-cb55-76cb-a24d-9d69d7f84f1c","workflow":"review-pr","workflow_version":1,"status":"running","progress":{"total":6,"pending":3,"waiting":2,"succeeded":1,"failed":0,"skipped":0,"cancelled":0}}
{"type":"task_waiting","run_id":"01a2227a-cb55-76cb-a24d-9d69d7f84f1c","task_id":"01a2227a-cb55-76cb-a24d-9d6ba93bc686","node_id":"review-api","title":"Review API changes","waiting_since":"2026-11-28T14:06:42.517Z"}
{"type":"node","run_id":"01a2227a-cb55-76cb-a24d-9d69d7f84f1c","node_id":"review-api","task_id":"01a2227a-cb55-76cb-a24d-9d6ba93bc686","node_type":"agent","title":"Review API changes","status":"succeeded","previous":"waiting","decision":"approve","summary":"API diff looks safe","actor":"review-agent","completed_at":"2026-11-28T14:06:42.624Z"}
{"type":"run","run_id":"01a2227a-cb55-76cb-a24d-9d69d7f84f1c","status":"succeeded","progress":{"total":6,"pending":0,"waiting":0,"succeeded":6,"failed":0,"skipped":0,"cancelled":0},"ended_at":"2026-11-28T14:07:12.991Z","error":null}
```

```bash
# Follow one run (Ctrl-C stops the watch).
lightflow run watch "$RUN_ID" --interval-ms 500

# One-shot trigger: wait for the next task line.
lightflow run watch "$RUN_ID" | grep --line-buffered -m1 '"type":"task_waiting"'

# Then inspect and complete the waiting task.
lightflow --json task list --run "$RUN_ID"
lightflow task show "$TASK_ID"
lightflow task complete "$TASK_ID" --decision approve --summary "LGTM" --output reply.json
```

An AI agent's monitor tool should start `lightflow run watch <run-id>` as a
long-lived process and match its stdout against `"type":"task_waiting"`. The
monitor can stay armed for the whole run: each agent task that starts waiting
produces exactly one such line, and a final `run` line with a terminal status
means the watch has exited `0`. Watching a missing run, or losing the daemon
while watching, exits `1` with the usual CLI error on stderr.

## YAML reference

A workflow definition is a single YAML document. Unknown keys are rejected.

```yaml
name: review-pr                     # [a-z0-9][a-z0-9_-]{0,63}
description: Review before merge    # optional, <= 2000 chars

policy:                             # optional
  join: all                         # all | any, default all
  on_failure: fail_run              # fail_run | continue, default fail_run

input:                              # optional
  fields:
    repo:
      type: string                  # string | number | integer | boolean | object | array
      required: true                # default true
      description: "owner/name"     # optional
    pr:
      type: integer
      required: true

nodes:
  - id: start                       # unique, [A-Za-z0-9][A-Za-z0-9_-]{0,63}
    type: noop                      # agent | noop | join | delay
    title: Start                    # required, <= 200 chars

  - id: review-api
    type: agent
    title: Review API changes
    instructions: |                 # required for agent, <= 200_000 chars
      Inspect the API diff, then approve or reject.
    needs: [start]                  # optional, must reference existing nodes
    mode: single                    # optional agent mode: single | board | subagent
    join: all                       # optional, overrides workflow policy
    on_failure: fail_run            # optional for agent, overrides workflow policy
    output:                         # optional agent output schema
      fields:
        risk:
          type: string
          required: true
          enum: [low, medium, high]
        findings:
          type: array
          required: false

  - id: review-ui                    # a second parallel branch
    type: agent
    title: Review UI changes
    instructions: Inspect the UI diff, then approve or reject.
    needs: [start]
    output:
      fields:
        risk:
          type: string
          required: true
          enum: [low, medium, high]

  - id: merge
    type: join
    title: Both reviews done
    needs: [review-api, review-ui]  # a join needs at least two needs

  - id: cooldown
    type: delay
    title: Wait before release
    duration: 30s                   # required for delay: <integer><ms|s|m|h|d>
    needs: [merge]

  - id: improve
    type: loop
    title: Improve in three passes
    needs: [cooldown]
    iterations: 3                   # required for loop: 1..100
    body:                           # required, non-empty; body needs stay inside the body
      - id: critique
        type: agent
        title: Critique
        instructions: Find what still needs work; submit the critique in content.
      - id: revise
        type: agent
        title: Revise
        needs: [critique]
        instructions: Revise using the same iteration's critique and the previous revision.
```

Rules:

- Definitions are immutable versions. `define` is idempotent only when the
  canonical hash matches the latest version; otherwise it creates version
  `latest + 1`. A definition matching an older version still creates a new
  version.
- Node output fields and workflow input fields use the same validation: each
  field has a type, defaults to required, may declare a scalar `enum`, and is
  validated strictly (unknown fields and explicit `null` are rejected).
- No node can depend on itself, and cycles are reported with a node path.
- `noop` and `join` nodes cannot carry `instructions`, `output`, `duration`,
  or `on_failure`; `delay` requires `duration`; `agent` requires
  `instructions` and cannot have `duration`.
- `loop` requires `iterations` (1..100) and a non-empty `body`; body nodes
  may depend only on body nodes, body roots run after the loop's `needs`, and
  each iteration starts after the previous iteration's sink nodes finish.
  Nested loops are rejected. A loop expands to ordinary nodes at run time:
  `body[0].node` becomes `loop-id#1.node`, and each later iteration gets the
  previous iteration's sink nodes as upstream, so `upstream` can be used to
  carry state between iterations. The panel draws the loop as one collapsed
  card with `×N`.
- `mode` is only allowed on `agent` nodes. `single` is the normal one-worker
  behavior. `board` makes the task a lead for `herdr-compose board` (0.2.4+)
  workers on other machines; `subagent` lets the lead use its own local
  subagent tool. Board is pure-pull: workers poll `board next` themselves and
  no Board content is delivered with `hc send`.
- The run's pinned version snapshots the definition; later versions do not
  change an existing run.

## HTTP API

All responses are JSON with `snake_case` keys. Failures use one envelope:

```json
{"error":{"code":"validation_error","message":"...","details":[{"path":"nodes[1].needs[0]","message":"unknown node"}]}}
```

Every failure includes `details`, an array of `{path, message}` objects. It is
empty when the error has no field-level details, for example on not-found and
state-conflict responses.

Status codes: `400` validation/parse, `404` missing, `409` state conflict,
`500` internal.

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Health and runtime information |
| `GET` | `/api/workflows` | List workflows (`limit`, `offset`) |
| `POST` | `/api/workflows` | Define raw YAML; `201` new version, `200` unchanged |
| `GET` | `/api/workflows/{name}` | Latest version, history, definition, YAML |
| `GET` | `/api/workflows/{name}/versions/{version}` | One version |
| `POST` | `/api/workflows/{name}/runs` | Start a run with `{version?, input?}` |
| `GET` | `/api/runs` | List runs (`workflow`, `status`, `limit`, `offset`) |
| `GET` | `/api/runs/{id}` | Run with definition, YAML, nodes, events, input |
| `POST` | `/api/runs/{id}/cancel` | Cancel a running run |
| `GET` | `/api/tasks` | Waiting agent tasks (`workflow`, `run_id`, `limit`, `offset`) |
| `GET` | `/api/tasks/{task_id}` | Task detail, including terminal tasks |
| `POST` | `/api/tasks/{task_id}/complete` | Complete a waiting task |
| `POST` | `/api/shutdown` | Graceful shutdown |
| `GET` | `/` | Embedded read-only UI |

### API examples

```bash
BASE=http://127.0.0.1:8787

curl -s "$BASE/api/health"

# Define a workflow version from a YAML file.
curl -s -X POST "$BASE/api/workflows" \
  -H 'Content-Type: application/yaml' \
  --data-binary @examples/review.yaml

curl -s "$BASE/api/workflows"
curl -s "$BASE/api/workflows/review-pr"
curl -s "$BASE/api/workflows/review-pr/versions/1"

# Start a run with input.
curl -s -X POST "$BASE/api/workflows/review-pr/runs" \
  -H 'Content-Type: application/json' \
  -d '{"input":{"repo":"acme/api","pr":42}}'

curl -s "$BASE/api/runs?workflow=review-pr&status=running"
curl -s "$BASE/api/runs/$RUN_ID"

# Poll for agent work. The list only contains waiting agent tasks of running runs.
curl -s "$BASE/api/tasks"
curl -s "$BASE/api/tasks/$TASK_ID"

# Complete a task. decision and summary are required; output is validated
# against the node's output schema; content is optional free-form text
# (trimmed, at most 50,000 characters); actor is optional.
curl -s -X POST "$BASE/api/tasks/$TASK_ID/complete" \
  -H 'Content-Type: application/json' \
  -d '{"decision":"approve","summary":"LGTM","output":{"risk":"low"},"content":"Reviewed the API diff; no blockers.","actor":"review-agent"}'

curl -s -X POST "$BASE/api/runs/$RUN_ID/cancel"
curl -s -X POST "$BASE/api/shutdown"
```

Completion is first-write-wins. Retrying the same envelope (ignoring `actor`)
returns `200` with `idempotent:true`; a different payload or a non-waiting
task returns `409`. `content` is part of the idempotency comparison, so a
retry with different content conflicts. It is stored on the completed node:
`GET /api/tasks/{task_id}` returns it as `completion.content`,
`GET /api/runs/{run_id}` returns it as `nodes[].content`, and downstream agent
tasks receive it as `upstream[<node>].content`. The `agent_completed` event
payload does not include the full content.

## TypeScript client

`ts/src/client.ts` is the typed HTTP client plus detached-daemon startup. The
same code backs the CLI and tests:

```ts
import { ensureDaemon } from './ts/src/client.ts';

const { client } = await ensureDaemon({ dataDir: '/tmp/lightflow-demo', port: 0 });
const defined = await client.defineWorkflow(await Bun.file('examples/review.yaml').text());
const run = await client.startRun(defined.name, { input: { repo: 'acme/api', pr: 42 } });
const [task] = await client.listTasks({ run_id: run.id });
if (task) {
  const detail = await client.getTask(task.task_id);
  console.log(detail.title);
  await client.completeTask(task.task_id, {
    decision: 'approve',
    summary: 'LGTM',
    output: { risk: 'low' },
    content: 'Reviewed the API diff; no blockers.',
    actor: 'lib-example',
  });
}
await client.shutdown();
```

Methods mirror the HTTP API: `listWorkflows`, `defineWorkflow`, `getWorkflow`,
`getWorkflowVersion`, `startRun`, `listRuns`, `getRun`, `cancelRun`,
`listTasks`, `getTask`, `completeTask`, `health`, and `shutdown`.

## Monitoring and a script agent loop

Lightflow has no push channel: no SSE, no WebSocket, and no callbacks. The
supported monitoring pattern is to poll the read-only API:

- `GET /api/tasks` returns waiting agent tasks of running runs, oldest first.
- `GET /api/tasks/{task_id}` returns instructions, the reply spec, upstream
  node results (including upstream completion `content`), and the run input.
- `GET /api/runs/{run_id}` returns node and event timelines.
- `GET /api/runs?status=running` gives the active runs.

`examples/agent-loop.sh` demonstrates the loop. It polls `lightflow task
list`, prints the pending tasks as JSON, and prints a commented completion
template. It never approves or rejects anything on its own; the decision must
come from a human or an agent that has actually reviewed the task.

```bash
# Run one iteration and exit.
ONCE=1 \
  LIGHTFLOW_BIN=./ts/dist/lightflow \
  LIGHTFLOW_HOME=/tmp/lightflow-demo \
  examples/agent-loop.sh

# Poll every 10 seconds until interrupted.
INTERVAL=10 \
  LIGHTFLOW_BIN=./ts/dist/lightflow \
  LIGHTFLOW_HOME=/tmp/lightflow-demo \
  examples/agent-loop.sh
```

`LIGHTFLOW_BIN` is only needed when `ts/dist` is not on `PATH`. If no
daemon is running for `LIGHTFLOW_HOME`, `task list` starts one.

A typical agent loop:

1. Poll `task list` until a task appears.
2. Fetch `task show` for the instructions, output schema, upstream output, and
   upstream completion content.
3. Do the work (outside Lightflow; Lightflow does not execute commands).
4. Complete the task with `--decision`, `--summary`, and `--output`, plus
   optional `--content` (or a `--reply` JSON envelope).
5. Keep polling; the daemon advances the DAG and the run reaches a terminal
   state when all nodes finish.

## Web UI

`GET /` serves `ui/index.html`, embedded into the binary at compile time. It is
a self-contained, offline, read-only execution console: no CDN, framework,
build step, or external network request. Rendering uses inline SVG and vanilla
JavaScript.

Hash routes:

- `#/workflows` — workflow card library with mini DAG previews
- `#/workflows/{name}` — versioned definition canvas, policies, run history
- `#/runs` — filterable run list
- `#/runs/{id}` — execution canvas colored by node status, with pan/zoom,
  a node inspector, waiting-task inbox, and event timeline
- `#/tasks` — waiting tasks grouped by run; `#/tasks/{id}` opens the detail
  drawer

The layout is a persistent left sidebar with an independently scrolling content
pane and a fixed top bar; hash navigation replaces only the content pane, so
deep links and browser back/forward work without a full page reload.

The UI issues only `GET` requests. It never defines, starts, completes, or
cancels anything. The workflow start entry copies a ready-to-use agent prompt
(goal, input schema, runbook, and constraints); the workflow detail view also
shows that prompt in a "Run with an agent" card. The task drawer copies a CLI
completion command (including a `--reply -` envelope) for you to run yourself.

Lists poll every 5 seconds; run detail polls every 2 seconds while the run is
`running` and stops when it reaches a terminal state. Polling pauses while the
tab is hidden and preserves canvas pan, zoom, and selection. No push transport
is used.

## Examples

- `examples/review.yaml` — noop, two parallel review agents, a join, a final
  sign-off agent, and a delay.
- `examples/agent-loop.sh` — polling monitor with a commented completion
  template. It does not auto-approve.
- `examples/tavily-search.yaml` — two parallel Tavily searches, a join, source
  extraction, and a cited research brief, driven by a DeepSeek Harness agent.
- `examples/progress-demo.yaml` — a slow, fully automatic 10-node DAG for
  watching live node transitions in the Workflows panel.
- `examples/content-demo.yaml` — two agent nodes that submit free-form text as
  node `content`, with the second reading the first through upstream results.
- `examples/loop-demo.yaml` — a fixed-count loop that repeats a critique/revise
  body three times.
- `examples/agent-board-demo.yaml` — a `mode: board` lead that creates a
  herdr-compose Board goal for other machines.

## DeepSeek Harness plugin

`integrations/dsh-lightflow` is a DeepSeek Harness (DSH) bundle that exposes
this daemon to DSH agents as model-facing tools. It is a thin adapter over the
CLI: define and inspect workflows, start and follow runs, list and read waiting
agent tasks, and complete them with a validated decision and output. On the web
surface it also adds a **Workflows** panel to the right sidebar.

> **New to this stack?** Follow the zero-to-running guide in
> [`INSTALL.md`](INSTALL.md) (DSH, Lightflow CLI, plugin, herdr, verification).

| Tool | CLI command |
| --- | --- |
| `lightflow_workflow_define` | `workflow define -` |
| `lightflow_workflow_list` | `workflow list` |
| `lightflow_workflow_show` | `workflow show` |
| `lightflow_run_start` | `workflow run` |
| `lightflow_run_list` | `run list` |
| `lightflow_run_show` | `run show` |
| `lightflow_task_list` | `task list` |
| `lightflow_task_show` | `task show` |
| `lightflow_task_complete` | `task complete` |

### Install

The bundle is installed from this repository; no npm release is required.

1. Install the CLI, for example with mise:

   ```bash
   mise use -g github:KonghaYao/lightflow@0.5.0
   ```

2. In DSH open **Plugins → Add plugin** and paste:

   ```text
   github:KonghaYao/DS-Bot#path:/lightflow/integrations/dsh-lightflow
   ```

3. Enable the `@konghaoyao/dsh-lightflow` bundle and its `lightflow` row.

For a web/custom CLI profile, use
`dsh plugin --profile web add 'github:KonghaYao/DS-Bot#path:/lightflow/integrations/dsh-lightflow'`
and enable the bundle in **Plugins**. A local checkout can be installed by
choosing its `lightflow/integrations/dsh-lightflow` directory instead.

The plugin resolves `binary` from its config, `LIGHTFLOW_BIN`, common install
locations (`~/.local/bin`, mise shims, Cargo, Homebrew, `/usr/local/bin`), and
then `PATH`; `dataDir` falls back to `LIGHTFLOW_HOME` and `~/.lightflow`. The
first call auto-starts the daemon, and the plugin never starts or stops it
directly. Lightflow has no push channel, so agents poll
`lightflow_task_list` again after each completion. See
[`INSTALL.md`](INSTALL.md) for configuration,
verification, update, and uninstall details.

### Dispatch skill: `use-lightflow`

`integrations/dsh-lightflow/skill/use-lightflow` packages the orchestrator loop
used in the dogfood runs: start a Lightflow run, hand each waiting task to a
herdr agent through `hc send --wait`, validate the worker's JSON, and complete
the task with its `output`/`content`. The bundle registers it at activation, so
installing the plugin also installs the skill; no manual copy is needed.

For a filesystem-only install (without the plugin), copy the directory:

```bash
mkdir -p ~/.agents/skills
cp -R integrations/dsh-lightflow/skill/use-lightflow ~/.agents/skills/use-lightflow
```

It triggers on “use-lightflow”, “Lightflow + herdr”, or a request to divide a
DAG's tasks among several herdr terminals. The skill keeps large payloads on
the shared filesystem, one task per terminal at a time, and rejects rather than
fabricates when a worker fails.

An `agent` node can set `mode: board` to become a lead for
[`herdr-compose`](https://github.com/KonghaYao/herdr-compose) 0.2.4+ Board
workers on other machines, or `mode: subagent` to use its own local subagent
tool. Board is pure-pull: workers run `herdr-compose board next` themselves,
and no Board content is delivered through `hc send`. See the skill's
`references/agent-board.md`.

### Right-sidebar panel

In the DSH web GUI the bundle registers a **Workflows** tab in the right
sidebar, also reachable from the conversation header button and the sidebar
guide. It opens on the **Graph** view: the selected workflow's DAG drawn
top-to-bottom like a small Dify/n8n canvas — rounded node cards with type
badges, Bézier edges with arrowheads, and node colors from the selected run's
status. Nodes can be clicked for an inspector (status, decision, summary,
dependencies); a completed node that submitted free-form text carries a small
**TXT** chip, and its inspector shows that text with a copy button. Zoom
controls and a fit-width default keep the graph readable in the narrow panel. A **Runs** toggle shows the previous list, and the run selectors switch
between a workflow's runs.

The panel polls the same-origin host routes `GET /lightflow/summary` and
`GET /lightflow/graph?workflow=…&run=…` every 5 seconds; both are read-only and
never auto-start the daemon. The tab auto-opens once per session. After
installing or updating the bundle, refresh the page so the browser loads the
new client half.

### Dogfood: a Tavily research workflow

`examples/tavily-search.yaml` defines `tavily-research`: two parallel Tavily
searches (basic, and advanced with a generated answer), a `join`, an extraction
step over the best three URLs, and a cited research brief.
`scripts/tavily.mjs` is the zero-dependency client for the Tavily gateway at
`https://tavily.claude-code-best.win`; `docs/tavily-search.md` documents it.

The checked-in run used the DSH plugin tools only for Lightflow — no CLI
fallback — and delegated the actual Tavily work to the long-lived `peri` agent
already running inside herdr (`t1q`):

```text
lightflow_workflow_define(yaml) -> lightflow_run_start(tavily-research)
  -> lightflow_task_list / lightflow_task_show
  -> hc send t1q --wait        # search / extract / synthesis turns 27-30
  -> lightflow_task_complete
```

The run `01a22a24-ff71-701d-9ee5-141914edb1ac` finished `succeeded` with 7/7
nodes and a cited brief on the Tokio async runtime. See
`docs/dogfood-report.md` for the full timeline, herdr turns, task ids, sources,
and the final brief.

## Not included

Lightflow does not include a shell or HTTP executor, does not call models,
does not schedule cron or webhooks, and does not provide authentication,
multi-tenancy, retries, or workflow deletion. Runs and definitions are kept
locally in SQLite.
