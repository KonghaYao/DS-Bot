# Lightflow

Lightflow is a local, single-process, SQLite-backed YAML DAG workflow daemon. This bundle exposes its CLI as model-facing DSH tools so an agent can define workflows, start runs, pick up waiting agent tasks, and report decisions back into the DAG.

Lightflow does not execute the work itself. It records workflow versions and runs, and turns agent nodes into tasks; the DSH agent does the actual work (reading code, editing files, running tests) with its other tools.

## Tools

All tools call the local `lightflow` binary once in `--json` mode. Results are JSON; commands that list records return an object that contains the array.

| Tool | Parameters | Underlying command | Returns |
| --- | --- | --- | --- |
| `lightflow_workflow_define` | `yaml` (string, required) | `workflow define -` (YAML on stdin) | `{name, version, hash, node_count, created}` |
| `lightflow_workflow_list` | none | `workflow list` | `{workflows: [...]}` |
| `lightflow_workflow_show` | `name` (required), `version` (integer, optional) | `workflow show NAME [--version N]` | Workflow metadata, version history, definition, and YAML |
| `lightflow_run_start` | `workflow` (required), `version` (integer, optional), `input` (object, optional) | `workflow run NAME [--version N] --input -` | New run with `id`, `status`, pinned version, and progress |
| `lightflow_run_list` | `workflow` (optional), `status` (`running`/`succeeded`/`failed`/`cancelled`, optional) | `run list [--workflow NAME] [--status S]` | `{runs: [...]}` |
| `lightflow_run_show` | `run_id` (required) | `run show ID` | Run detail: status, progress, definition, input, nodes, events |
| `lightflow_task_list` | `run_id` (optional), `workflow` (optional) | `task list [--run ID] [--workflow NAME]` | `{tasks: [...]}` waiting agent tasks, oldest first |
| `lightflow_task_show` | `task_id` (required) | `task show ID` | Instructions, `reply_spec`, upstream results, run input, completion |
| `lightflow_task_complete` | `task_id`, `decision` (`approve`/`reject`), `summary` (required); `output` (object, optional), `content` (free-form text, optional, max 50,000), `actor` (string, optional) | `task complete ID --reply -` with a JSON envelope | Completion result with updated `node_status` and `run_status` |

`lightflow_run_start` always sends `--input -`; an omitted `input` becomes `{}`. `lightflow_task_complete` sends one `--reply -` JSON envelope with `decision`, `summary`, and only the optional `output`, `content`, and `actor` the caller supplied, so structured output and free-form text can be submitted together. Workflow versions are immutable: an unchanged YAML reuses the latest version, and any change creates the next version.

## Right-sidebar panel

Version 0.9.0 extends the Web-only browser half: a graph-first **Workflows** tab in the right sidebar. The host registers same-origin JSON routes, so the page never fetches the daemon's own origin and no CORS is involved.

The panel registers a page tab type (`id: '@konghaoyao/dsh-lightflow'`, `kind: 'lightflow-workflows'`), a guide entry for it, its body in the `sidebar.right.pane.tab` seat, and a small nodes button in `conversation.session.header.utilities` (`order: -10`) that opens the tab. It also opens itself once per Session when a Session is mounted and no tab of that kind is already open. Copy comes from the `lightflowPanel` locale namespace (`en`, `zh`); styles use the host design tokens (`--dsw-alias-*` surfaces, hairlines, labels, status colors, radii and fonts), so the panel follows light and dark themes and matches native DSH chrome.

The tab has two views behind a small `Graph | Runs` segmented toggle; **Graph** is the default.

### Graph view

The panel draws no title row of its own — the sidebar tab already names it. A compact top toolbar holds the `Graph | Runs` segmented control on the left and, on the right, the daemon status dot (with its tooltip) and an icon-only refresh button. Below it the workflow `<select>` and run `<select>` (that workflow's runs, defaulting to the running run else the latest) share one 28 px row with the selected run's status pill inline; the refresh button re-reads both routes, and nothing in the panel opens an external page. In place of stat cards, one 11 px muted caption line reads `3 workflows · 5 runs · 0 running · 0 waiting`, tinting only the running/waiting numbers when they are above zero. All chrome uses the host's `--dsw-alias-*` design tokens, `--dsw-font-family`, and native control heights, so light and dark themes match the rest of DSH.

- The canvas is a vertical top-to-bottom rank layout: rank = longest path from the roots, siblings sit side by side and centered, rank gap 54 px, sibling gap 16 px, padding 16 px.
- Node cards are 150×54 px, absolutely positioned over an SVG edge layer: a type badge (`AGENT`, `NOOP`, `JOIN`, `DELAY`, `LOOP`), an agent-mode chip (`BOARD`/`SUB`) when set, the title clamped to two lines, and the node id. A left accent bar and a status dot use the selected run's node status — `succeeded` green, `running` blue with a pulse, `waiting` amber, `failed` red, and `pending`/`skipped`/`cancelled` grey. Without a run, every card is neutral. A node that submitted a free-form text body (`content`) also carries a tiny **TXT** chip; the card keeps its 150×54 layout and two-line title clamp.
- Every `needs` edge is a cubic Bézier from the parent's bottom center to the child's top center with an arrow marker, so a join node shows all its incoming edges.
- The canvas scrolls vertically inside the panel and only scrolls horizontally when a rank is wider than the panel. `−`, the percentage/fit button, and `+` scale the inner canvas (`transform: scale()`, top-left origin) between 70% and 200%; fit width is the default and never upscales past 100%. The zoom control is a native hairline surface with 26 px controls.
- Clicking a node opens a compact popover anchored to that card, floating over the canvas with no layout shift: title and node id, type/status/needs/decision/summary rows, and for `waiting` nodes the "Waiting for an agent" hint. Placement is measured at open time with `getBoundingClientRect()`: right of the card when it fits, flipped to the left when the right overflows, and below the card when the panel is narrower than 330 px or neither side fits; top/bottom are clamped inside the panel. The popover caps at 300×340 px with internal scroll, closes on its × button, the same node, an outside pointerdown, Escape (which returns focus to the card), canvas scroll, zoom, view/workflow/run changes, or a window resize, and keeps the selected-node ring while open. The overlay is pointer-transparent (`pointer-events: none`; the popover alone is `auto`), and a capture-phase document `pointerdown` dismisses only when the target is outside both the popover and the open node card. Toolbar, zoom, select, refresh, and another-node clicks therefore act and dismiss in the same click; clicking inside the popover does nothing.
- When that node has non-empty `content`, the popover adds a **Submitted text** block: a localized label, a **Copy** button backed by `navigator.clipboard` that shows **Copied** on success (a missing or failing clipboard is silent), and a code-font `<pre>` with `white-space: pre-wrap`, `word-break: break-word`, a 200 px max height, and its own scrollbar. Null or empty content renders no block; running and waiting nodes have none.
- No workflow → "No workflows yet". A workflow with no runs still draws the definition with neutral nodes plus a "no runs yet" note. A stopped daemon shows the existing offline card.

### Runs view

The Runs view keeps the existing list: each run shows a status pill (`running`, `succeeded`, `failed`, `cancelled`), workflow version, progress over `succeeded + skipped` / `total`, a waiting badge, a short timestamp, and an in-panel action: clicking a row selects that run and switches to the graph. The list is filtered to the selected workflow; no row opens an external page.

The body polls every 5000 ms, pauses while `document.hidden`, shows a small error line when a fetch fails, and clears its timers and resize observer on unmount.

### Summary route contract

`GET /lightflow/summary`, registered as an exact route through `ctx.webServer.register`. It is read-only and never starts a daemon.

| Property | Behaviour |
| --- | --- |
| Method | `GET` only; anything else is `405` with `allow: GET` (`HEAD` included) |
| Content type | `application/json; charset=utf-8` |
| Caching | `cache-control: no-store` on every response; the host caches the computed body for 2 seconds per client |
| Failure | Always a JSON body; a handler failure never throws to the HTTP carrier |
| Probe | `lightflow status` (5 s timeout) — the command that never auto-starts a daemon |
| Lists | `workflow list` and `run list` (10 s timeout each), passed through unchanged |

Running daemon:

```json
{
  "running": true,
  "generated_at": "2026-11-30T01:00:00.000Z",
  "daemon": {
    "version": "0.5.0",
    "pid": 12345,
    "port": 8787,
    "started_at": "2026-11-30T00:59:00.000Z",
    "data_dir": "/Users/me/.lightflow"
  },
  "ui_url": "http://127.0.0.1:8787/",
  "workflows": [{ "name": "review-pr", "latest_version": 3, "node_count": 5, "run_counts": {}, "last_run": {} }],
  "runs": [{ "id": "run-1", "workflow": "review-pr", "workflow_version": 3, "status": "running", "progress": { "total": 5, "waiting": 1, "succeeded": 2, "skipped": 1 } }],
  "counts": { "workflows": 1, "runs": 1, "running": 1, "waiting": 1 }
}
```

Stopped daemon (`status` throws, for example because no runtime file exists):

```json
{ "running": false, "generated_at": "2026-11-30T01:00:00.000Z", "error": "lightflow status failed: daemon is not running (no runtime file at …)" }
```

A running snapshot may also carry `error` when a list call failed: the daemon answered `status` but the store could not be read, so the counts cover the lists that did load (empty arrays). `counts.waiting` sums every run's `progress.waiting`; `counts.running` counts runs whose status is `running`. `ui_url` uses the reported port, falling back to the CLI default `8787` if the health answer omits a valid one.

### Graph route contract

`GET /lightflow/graph?workflow=<name>&run=<id>` (both query parameters optional), registered as a second exact route. Same headers and failure discipline as the summary route: `application/json; charset=utf-8`, `cache-control: no-store`, `GET` only (405 otherwise), and every failure is a JSON body.

Selection rules:

1. The probe is `lightflow status` (5 s); a stopped daemon is a normal `200` answer with `{ running: false, error }` and no other CLI call.
2. No `workflow` → the first entry of `workflow list`; an empty list returns `{ workflow: null, definition: null, run: null, runs: [] }` with `200`.
3. An unknown `workflow` → `404 {"error":"unknown workflow: <name>"}`.
4. No `run` → the workflow's running run if any, else the latest by `created_at`; no runs → `run: null` while the definition still comes back.
5. A `run` of another workflow → `400`; a `run` that cannot be found → `404`; other CLI failures → `500` with `{error}`.

Data comes from `workflow show NAME` (definition + metadata), `run list --workflow NAME` (selector), and `run show ID` (node statuses). Each `run show` node passes `content` through as a string or `null`: the free-form text the agent submitted with its decision, summary, and output. Each query is cached for 2 seconds per client and per requested `workflow` + `run` pair.

```json
{
  "generated_at": "2026-11-30T02:00:00.000Z",
  "ui_url": "http://127.0.0.1:8787/",
  "workflow": { "name": "tavily-research", "description": "Research brief", "latest_version": 1 },
  "definition": {
    "policy": { "join": "all", "on_failure": "fail_run" },
    "nodes": [
      { "id": "start", "type": "noop", "title": "Start", "needs": [] },
      { "id": "search-broad", "type": "agent", "title": "Broad search", "needs": ["start"] },
      { "id": "collect", "type": "join", "title": "Both returned", "needs": ["search-broad", "search-deep"] }
    ]
  },
  "run": {
    "id": "01a22a24-ff71-701d-9ee5-141914edb1ac",
    "status": "succeeded",
    "progress": { "total": 7, "waiting": 0, "succeeded": 7, "skipped": 0 },
    "created_at": "2026-11-30T01:49:57.489Z",
    "ended_at": "2026-11-30T01:53:39.338Z",
    "nodes": [
      { "node_id": "search-broad", "type": "agent", "title": "Broad search", "status": "succeeded", "decision": "approve", "summary": "…", "content": "…", "needs": ["start"] }
    ]
  },
  "runs": [
    { "id": "01a22a24-ff71-701d-9ee5-141914edb1ac", "status": "succeeded", "created_at": "2026-11-30T01:49:57.489Z", "ended_at": "2026-11-30T01:53:39.338Z" }
  ]
}
```

Offline:

```json
{ "running": false, "generated_at": "2026-11-30T02:00:00.000Z", "error": "daemon is not running (no runtime file at …)" }
```

The route never starts a daemon and never throws to the HTTP carrier.

## Configuration

The bundle inserts one plugin row with this config:

```yaml
- insert:
    - id: lightflow
      name: '@konghaoyao/dsh-lightflow'
      config:
        binary: ''
        dataDir: ''
```

| Key | Type | Default and environment fallback |
| --- | --- | --- |
| `binary` | string | `LIGHTFLOW_BIN`, then `lightflow` on `PATH` |
| `dataDir` | string | `LIGHTFLOW_HOME`, then the CLI default `~/.lightflow` |

Precedence is bundle config, then environment, then default. An empty `dataDir` falls through to the environment and, when that is also empty, no `--data-dir` flag is sent. Values are read when the plugin activates, so reload the plugin after changing the config or environment.

Agent nodes accept `mode: single | board | subagent`; `board` delegates coordination to `herdr-compose board` and `subagent` uses the lead's local subagent tool. The panel only displays the mode; the dispatcher chooses the prompt and Board flow.

The shipped `binary` is empty: the plugin checks `LIGHTFLOW_BIN`, `~/.local/bin/lightflow`, mise shims, `~/.cargo/bin/lightflow`, `/opt/homebrew/bin/lightflow`, `/usr/local/bin/lightflow`, and then `PATH`. Set `binary` when the executable lives somewhere else. Set `dataDir` to a dedicated directory to isolate this agent's workflows and runs from other Lightflow users on the same machine.

Tool invocations run synchronously with a 60-second timeout and a 10 MiB stdout cap; the read-only summary route passes tighter budgets (5 s for `status`, 10 s for each list) so its HTTP response stays quick. CLI errors are surfaced using the JSON error message and any field-level `details` (for example a workflow validation path), or the raw stderr text when the CLI did not produce JSON.

## Install

1. Open **Plugins > Add plugin** and paste `github:KonghaYao/DS-Bot#path:/lightflow/integrations/dsh-lightflow` (web profiles can use `dsh plugin --profile web add`), or choose a local `lightflow/integrations/dsh-lightflow` directory.
2. Confirm the `lightflow` bundle and its `lightflow` plugin row appear, then enable it if it is not enabled.
3. Run `lightflow_workflow_list` once; an empty list confirms the binary path and data directory work. The first call auto-starts the daemon.

This bundle needs no build step and no npm dependencies. The host half registers tools and the summary route; the browser half is the hand-written `client.js` module-loader bundle that `dsh.client` points at.

## Bundled skill

`lib/skill.js` reads `skill/use-lightflow/SKILL.md` from the installed package and registers it with `ctx.skills.register` when the bundle activates. The registration carries the skill directory as its `resourceBase`, so the `references/worker-prompt.md` and `references/workflow-template.yaml` pointers resolve from the installed copy. The skill is model- and user-invocable. It is part of the bundle rather than a separate copy under `~/.agents/skills`, so every profile that installs `@konghaoyao/dsh-lightflow` gets it; do not also keep a filesystem copy with the same name.

## Daemon lifecycle

- `workflow`, `run`, and `task` CLI commands reuse a healthy daemon for the data directory or auto-start a detached one. The plugin uses only these commands, so the first call may spend a moment starting the daemon, and later calls reuse it.
- `serve`, `status`, and `stop` never auto-start a daemon. The model-facing tools do not expose them; the panel's summary route calls only `status` (to detect a running daemon) and never starts one.
- The daemon is detached and is not stopped when the plugin is disabled or DSH exits. It keeps running until it is stopped explicitly, or until the machine restarts.
- Stop it with `lightflow --data-dir <dir> stop` (omit `--data-dir` for the default `~/.lightflow`). If a run is still active, stopping the daemon interrupts it.
- Runtime files live in the data directory: `lightflow.db` (SQLite/WAL), `daemon.json` (pid, host, port, version), `daemon.lock`, and `daemon.log`. The HTTP API and read-only UI listen on `127.0.0.1:8787` by default; `daemon.json` records the actual port.

## Polling, not push

Lightflow has no push transport: no SSE, WebSocket, callbacks, or webhooks. Each tool call is a snapshot, and nothing wakes an idle agent when a task becomes available. A later model turn must call `lightflow_task_list` again.

- `lightflow_task_list` returns only waiting agent tasks of running runs. `noop`, `join`, and `delay` nodes never appear there.
- After completing a task, poll `lightflow_task_list` again: the daemon advances the DAG and may expose downstream tasks.
- Use `lightflow_run_show` to follow a run. A run can stay `running` after its agent tasks are done because delay nodes are still waiting; `succeeded`, `failed`, and `cancelled` are terminal.
- Completion is first-write-wins. Retrying the same envelope is idempotent; a different payload, or a task that is no longer waiting, returns a state-conflict error.

## Example agent loop

1. Define a workflow, or reuse one already listed. `examples/review.yaml` defines `review-pr` with two parallel reviews, a join, a sign-off, and a 30-second delay.
2. Start a run: `lightflow_run_start({workflow: "review-pr", input: {repo: "acme/api", pr: 42}})`. Keep the returned run `id`.
3. Poll: `lightflow_task_list({run_id: "<run-id>"})`. Tasks for `review-api` and `review-ui` appear.
4. Inspect: `lightflow_task_show({task_id: "<task-id>"})`. Read `instructions`, `reply_spec`, `upstream`, and `run.input`.
5. Do the work outside Lightflow, using the agent's normal file, shell, and search tools.
6. Complete: `lightflow_task_complete({task_id: "<task-id>", decision: "approve", summary: "API changes look safe", output: {risk: "low"}, content: "Longer notes for the user…", actor: "review-agent"})`. The output must satisfy `reply_spec.output.fields`; `content` is optional free-form text stored on the node and shown in the node popover.
7. Repeat polling and completion. After both reviews pass, the `signoff` task appears; after sign-off, poll `lightflow_run_show` until the delay ends and the run reaches a terminal status.

## Limitations

- Lightflow is local-only and single-user: it has no authentication, multi-tenancy, retries, or workflow deletion.
- The plugin cannot run a task for the agent or call a model; it only records decisions and output the agent produces.
- There is no cancellation tool in this bundle. Cancel a run with `lightflow run cancel <run-id>` from a shell.
- Calls block until the CLI exits and time out after 60 seconds. Very large workflow or run payloads can exceed the 10 MiB stdout cap.
- There is no push channel and no background wake-up. Monitoring means polling from an active turn.
