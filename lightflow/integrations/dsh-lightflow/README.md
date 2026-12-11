# @konghaoyao/dsh-lightflow

Drive [Lightflow](../../README.md) YAML DAG workflows from DeepSeek Harness agents, and watch the local daemon from a right-sidebar panel.

The bundle adds nine model-facing tools — `lightflow_workflow_define`, `lightflow_workflow_list`, `lightflow_workflow_show`, `lightflow_run_start`, `lightflow_run_list`, `lightflow_run_show`, `lightflow_task_list`, `lightflow_task_show`, and `lightflow_task_complete` — plus a Web-only **Workflows** panel.

## Install

From DSH, open **Plugins > Add plugin** and paste the Git spec for this
subdirectory:

```text
github:KonghaYao/DS-Bot#path:/lightflow/integrations/dsh-lightflow
```

For a web/custom CLI profile, run
`dsh plugin --profile web add 'github:KonghaYao/DS-Bot#path:/lightflow/integrations/dsh-lightflow'`
and enable the bundle in **Plugins**. A local checkout can also be installed by
choosing the `lightflow/integrations/dsh-lightflow` directory. The bundle inserts a
`lightflow` plugin row; no build step or npm dependency is required.

The CLI must be installed separately (`mise use -g github:KonghaYao/lightflow@0.5.0`)
and is discovered from the config, `LIGHTFLOW_BIN`, common install locations,
or `PATH`. See [`INSTALL.md`](../../INSTALL.md).

## Bundled skill

The bundle embeds `skill/use-lightflow` and registers it through `ctx.skills` on activation, so installing the plugin also adds the `use-lightflow` dispatch skill for every session in the profile. The skill teaches the preflight, run, `hc send --wait` dispatch, validation, completion, parallel, and failure-handling loop. The files stay copyable for a filesystem-only install under `~/.agents/skills`; do not install both copies at once.

## Development

The bundle is written in TypeScript under `src/` and compiled to `build/`:

```bash
# from the repository root
./ts/node_modules/.bin/tsc -p integrations/dsh-lightflow/tsconfig.json
```

`build/index.js`, `build/client.js`, and `build/lib/*.js` are committed because DSH installs the bundle without running a build step; rebuild before publishing a change. The `package.json` exports point at `build/`.

## Configuration

```yaml
- insert:
    - id: lightflow
      name: '@konghaoyao/dsh-lightflow'
      config:
        binary: ''
        dataDir: ''
```

| Key | Default and fallback |
| --- | --- |
| `binary` | `LIGHTFLOW_BIN`, common install locations (`~/.local/bin`, mise shims, Cargo, Homebrew, `/usr/local/bin`), then `lightflow` on `PATH` |
| `dataDir` | `LIGHTFLOW_HOME`, then `~/.lightflow` |

`binary` must point at a Lightflow 0.5.0 or newer executable. Set `dataDir` to isolate workflows and runs; the first workflow/run/task call auto-starts a detached daemon for that directory, and the daemon stays up until `lightflow --data-dir <dir> stop`.

## Use

Start with `lightflow_workflow_define` (YAML), then `lightflow_run_start`, then poll `lightflow_task_list`. For each task: `lightflow_task_show`, do the work with the agent's normal tools, then `lightflow_task_complete` with `decision`, `summary`, and—only when the reply spec declares it—`output`. Lightflow has no push channel, so poll from an active turn; it never wakes an idle agent.

## Right-sidebar panel

In the DSH web GUI (where the `webServer` service exists), the bundle contributes a graph-first **Workflows** tab to the right sidebar. Open it from the nodes button in the conversation header, from the right sidebar's guide, or let it open itself once per Session.

- **Graph** (default): pick a workflow and a run, then read the DAG top to bottom. A `loop` node is one collapsed card with `×N`; an agent node with `mode: board` or `mode: subagent` carries a `BOARD`/`SUB` chip; its body tasks still appear in `lightflow_task_list` per iteration. Node cards are colored by the run's per-node status, Bézier edges with arrowheads drawn from every `needs` dependency, join nodes with several incoming edges, and click a node for a compact popover anchored beside it (type, status, needs, decision, summary, submitted text with a copy button, and a waiting hint for agent tasks; a loop inspector also shows its iteration count). The popover floats over the canvas without shifting the graph, prefers the right side, flips left or drops below when space is tight, and closes on ×, the same node, an outside click, Escape, scrolling, zooming, or changing view/workflow/run, without swallowing the click that dismisses it.
- **Runs**: the same tab behind the small `Graph | Runs` toggle, listing that workflow's runs with status, progress, and a waiting badge; clicking a row selects that run and shows it in the graph.

Completed nodes that stored a free-form `content` body carry a tiny **TXT** chip on their card; selecting one shows a **Submitted text** block in the popover with a **Copy** button (which flips to **Copied**) and a code-font, pre-wrapped body capped at 200 px with its own scroll. Nodes without content render no block, and running or waiting nodes never have any.

The panel uses the host's own design tokens and native control patterns, so it follows the DeepSeek Harness light and dark themes. A compact toolbar holds the `Graph | Runs` toggle, the daemon dot, and an icon-only refresh; below it the workflow and run selects share one row with the run status pill, and a single muted caption line reads `3 workflows · 5 runs · 0 running · 0 waiting` instead of stat cards. Both views keep the offline/error states. The canvas fits the sidebar width by default; `−`, the percentage/fit button, and `+` zoom the whole canvas between 70% and 200%, scrolling horizontally only when a rank is wider than the panel. A workflow with no runs still draws its definition with neutral nodes and a "no runs yet" note, and a stopped daemon shows the offline card.

The panel polls the same-origin host routes `GET /lightflow/summary` and `GET /lightflow/graph` every 5 seconds and pauses while the page is hidden. Both routes are read-only, answer 405 to any other method, send `cache-control: no-store`, and never start a daemon: the probe is `lightflow status`, so a stopped daemon stays stopped. The host caches each computation for 2 seconds (the graph per workflow + run), collapsing several open tabs into one probe.

See [docs/DETAIL.md](docs/DETAIL.md) for the full tool table, daemon behaviour, polling rules, an example loop, and the exact summary and graph route contracts.
