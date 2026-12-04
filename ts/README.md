# lightflow (TypeScript rewrite)

A full-stack TypeScript implementation of Lightflow on [Bun](https://bun.sh):
daemon, CLI, HTTP API, SQLite persistence, DAG engine, and embedded UI.

The Rust implementation is still the default release while parity work
continues; this package reads and writes the **same SQLite schema**, so an
existing `~/.lightflow` database can be opened by either binary.

## Status

Implemented:

- YAML parsing, strict validation, canonical JSON + SHA-256 hashing
  (hashes match the Rust implementation for the checked-in examples)
- SQLite schema, migrations, and `flock` daemon lock
- Engine: define, start run, advance (noop/join/agent/delay), complete task,
  cancel, scheduler tick
- Reads: workflows, versions, runs, nodes, events, tasks, upstream content
- HTTP API and embedded UI
- CLI: `serve`, `status`, `stop`, `workflow`, `run`, `task`, `run watch`
- Detached daemon auto-start and runtime file discovery

Still Rust-only / pending:

- The DSH plugin and its browser client are still JavaScript (next phase)
- Release packaging still builds the Rust binary
- Full Rust test-suite parity is being ported

## Commands

```bash
bun install
bun test
bunx tsc --noEmit
bun run dev -- --help          # run from this directory
bun run build                  # dist/lightflow (compiled single binary)
```

`bun run build` copies `../ui/index.html` to `src/ui.html.txt` first so the UI
is embedded in the compiled binary.

## Parity checks

```bash
# canonical hashes
bun test test/model.test.ts

# engine/HTTP
bun test test/engine.test.ts test/http.test.ts
```

A quick cross-binary check: define a workflow with the Rust binary, stop it, then
run the TS binary with `--data-dir` pointing at the same directory; the TS
daemon lists the workflow and can run/complete it.
