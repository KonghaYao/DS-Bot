# lightflow (TypeScript rewrite)

A full-stack TypeScript implementation of Lightflow on [Bun](https://bun.sh):
daemon, CLI, HTTP API, SQLite persistence, DAG engine, and embedded UI.

This is now the only implementation. It reads and writes the historical
SQLite schema, so an existing `~/.lightflow` database from the Rust era opens
directly.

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

- The DSH plugin under `integrations/dsh-lightflow` is TypeScript too, built to
  `build/`
- Releases are compiled with Bun into single executables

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
