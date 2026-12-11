# Lightflow × herdr — Dogfood Report

**Date:** 2026-11-30 (Asia/Shanghai, UTC+08:00)
**Run ID:** `01a22a24-ff71-701d-9ee5-141914edb1ac`
**Workflow:** `tavily-research` (version 1, 7 nodes: `start`, `search-broad`, `search-deep`, `collect`, `extract`, `synthesize`, `finish`)
**Input:** `{"query":"How does the Rust Tokio async runtime work?","max_results":4}`
**UI URL:** http://127.0.0.1:8787/#/runs/01a22a24-ff71-701d-9ee5-141914edb1ac
**Outcome:** `succeeded` — 7/7 nodes succeeded, 0 failed, 0 skipped. Created `2026-11-30T01:49:57.489Z`, ended `2026-11-30T01:53:39.338Z` (≈3m42s wall clock).

This run differs from the earlier direct-call dogfood in [`dogfood-report-direct.md`](dogfood-report-direct.md): the Tavily work was **not** done by the orchestrating agent over direct HTTP. It was delegated to a long-lived **herdr `peri` agent at address `t1q`** (workspace `tavily-search / 1`, cwd `~/code/private/tavily-search`, idle at turn 26 when the run began). The orchestrator only marshalled files and drove the Lightflow plugin tools.

## Task sequence

Both `search-broad` and `search-deep` were released at once by the DAG, but only one `t1q` terminal exists, so they were driven **serially** (broad first, then deep). The `collect` join still behaved correctly: it only fired after both search tasks were approved.

| # | Node | Task ID | t1q input file | t1q output file | `hc` turn | Completion |
|---|------|---------|----------------|-----------------|-----------|------------|
| 1 | `search-broad` | `01a22a24-ff71-701d-9ee5-141bfdb48eea` | `/tmp/lightflow-herdr/01a22a24-ff71-701d-9ee5-141914edb1ac/search-broad-input.json` | `/tmp/lightflow-herdr/01a22a24-ff71-701d-9ee5-141914edb1ac/search-broad-output.json` | **27** | 2026-11-30T01:50:58.446Z (09:50:58 +08) |
| 2 | `search-deep` | `01a22a24-ff71-701d-9ee5-141c4a1ff241` | `/tmp/lightflow-herdr/01a22a24-ff71-701d-9ee5-141914edb1ac/search-deep-input.json` | `/tmp/lightflow-herdr/01a22a24-ff71-701d-9ee5-141914edb1ac/search-deep-output.json` | **28** | 2026-11-30T01:51:42.758Z (09:51:42 +08) |
| 3 | `extract` | `01a22a24-ff71-701d-9ee5-141ec2679d03` | `/tmp/lightflow-herdr/01a22a24-ff71-701d-9ee5-141914edb1ac/extract-input.json` | `/tmp/lightflow-herdr/01a22a24-ff71-701d-9ee5-141914edb1ac/extract-output.json` | **29** | 2026-11-30T01:52:38.166Z (09:52:38 +08) |
| 4 | `synthesize` | `01a22a24-ff71-701d-9ee5-141fdec9ebba` | `/tmp/lightflow-herdr/01a22a24-ff71-701d-9ee5-141914edb1ac/synthesize-input.json` | `/tmp/lightflow-herdr/01a22a24-ff71-701d-9ee5-141914edb1ac/synthesize-output.json` | **30** | 2026-11-30T01:53:39.338Z (09:53:39 +08) |

Each node also has a `<node>-prompt.txt` in the same directory — the short Chinese prompt that told `t1q` to read the input file, do the work, write the output file, and reply `DONE` only.

Non-agent nodes (no waiting task): `start` (`…141a6cf3b836`), `collect` (`…141d7126c666`), `finish` (`…1420517f8cef`) — all succeeded automatically.

### 1. `search-broad` — 4 results (basic search)

Query: `How does the Rust Tokio async runtime work?` · gateway `POST https://tavily.claude-code-best.win/search`, `search_depth=basic`, `max_results=4`, `include_answer=false`. Kept 4 results, each `content` trimmed to exactly 400 chars.

| # | Title | URL | Score |
|---|-------|-----|-------|
| 1 | Tokio Is a Mini Operating System \| Wren Learns Rust | https://wrenlearnsrust.com/posts/tokio-mini-operating-system.html | 0.8441522 |
| 2 | Rust Async Runtime Deep Dive: Tokio Architecture \| Andrew Odendaal | https://andrewodendaal.com/rust-async-runtime-tokio-architecture | 0.83815056 |
| 3 | How Tokio's Runtime Actually Works (And Why It Matters) - Toxigon | https://toxigon.com/tokio-runtime | 0.8260112 |
| 4 | Rust Async Runtimes: Tokio vs async-std vs smol 2026 \| Rustify | https://rustify.rs/articles/rust-async-runtimes-tokio-vs-async-std-2026 | 0.7973991 |

### 2. `search-deep` — 3 results + generated answer (advanced search)

`search_depth=advanced`, `max_results=min(3,4)=3`, `include_answer=true`. Tavily returned a 734-char generated answer, passed through verbatim.

| # | Title | URL | Score |
|---|-------|-----|-------|
| 1 | Async Rust: What is a runtime? Here is how tokio works under the hood | https://kerkour.com/rust-async-await-what-is-a-runtime | 0.8707073 |
| 2 | Tokio Is a Mini Operating System \| Wren Learns Rust | https://wrenlearnsrust.com/posts/tokio-mini-operating-system.html | 0.8630457 |
| 3 | Rust Async Runtime Deep Dive: Tokio Architecture \| Andrew Odendaal | https://andrewodendaal.com/rust-async-runtime-tokio-architecture | 0.8530579 |

### 3. `extract` — 2 sources extracted, 1 skipped

Selected the 3 URLs both passes agreed on, then `POST https://tavily.claude-code-best.win/extract` with `{"urls":[...]}`.

| URL | Result |
|-----|--------|
| https://wrenlearnsrust.com/posts/tokio-mini-operating-system.html | extracted, 2000 chars kept |
| https://andrewodendaal.com/rust-async-runtime-tokio-architecture | extracted, 2000 chars kept |
| https://kerkour.com/rust-async-await-what-is-a-runtime | **skipped — "404 page not found"** |

(Note: the earlier run's report warns that extract `content` may be empty with text in `raw_content`; this gateway instance returned populated `content` for both documents, so no `raw_content` fallback was needed.)

### 4. `synthesize` — 263-word cited brief

No Tavily call in this step; pure synthesis over the four upstream outputs. `confidence: medium`, 3 inline citations, all resolving to upstream URLs.

## Final brief

> Tokio is a runtime for Rust's async/await model. Rust itself supplies the syntax and the Future trait but no executor, so a runtime must poll futures to completion; Tokio is widely used for Rust network services [2]. Its core pieces are a work-stealing, multi-threaded task scheduler; an async I/O driver built on epoll, kqueue, or IOCP; a timer system; and async versions of primitives such as channels, mutexes, and file I/O. These pieces are tightly integrated: the I/O driver wakes tasks on the scheduler, and timers hook into the same event loop [2].
>
> At the task level, tokio::spawn creates a lightweight task rather than an OS thread. The scheduler places it in a run queue, and a worker thread runs it until it reaches an .await. When the task waits on network I/O, it registers interest with the operating system's I/O multiplexer and yields instead of blocking the worker. A reactor waits for readiness; when data arrives, the task is marked ready and returned to a run queue, where a worker resumes it [1]. This is the reactor pattern, and it is why one thread can multiplex thousands of tasks instead of paying for a thread per connection [1].
>
> Tokio offers two runtime flavors: the default multi-threaded runtime, with one worker thread per CPU core and work-stealing so idle workers can take tasks from busy ones, and a current_thread runtime for cases such as WASM or embedded environments [3]. The overall effect is a small operating system inside the program, scheduling lightweight tasks across a worker pool and handling I/O without blocking [1].

**Citations**

1. Tokio Is a Mini Operating System | Wren Learns Rust — https://wrenlearnsrust.com/posts/tokio-mini-operating-system.html
2. Rust Async Runtime Deep Dive: Tokio Architecture | Andrew Odendaal — https://andrewodendaal.com/rust-async-runtime-tokio-architecture
3. Rust Async Runtimes: Tokio vs async-std vs smol 2026 | Rustify — https://rustify.rs/articles/rust-async-runtimes-tokio-vs-async-std-2026

Citation check (scripted): inline markers `[1][2][3]` ↔ citation indices `[1,2,3]` — every marker has an entry and every entry is used; all three URLs appear in upstream search results.

## Evidence: the DSH plugin tools drove Lightflow (not the CLI)

- Every Lightflow state transition went through the `@local/dsh-lightflow` MCP-style tools: `lightflow_run_start` → `lightflow_task_list` / `lightflow_task_show` → `lightflow_task_complete` → `lightflow_run_show`.
- `which lightflow` returns **nothing** — there is no `lightflow` executable on this host's PATH, so a CLI path was not even available.
- The run's event log records `actor: "dsh-dogfood-herdr"` on all four `agent_completed` events, i.e. the actor argument supplied through the plugin tool is what was persisted; task completion was first-write-wins through the plugin.
- Final `lightflow_run_show` reports `status: succeeded`, `progress: {total: 7, succeeded: 7, failed: 0}`, `ended_at: 2026-11-30T01:53:39.338Z`; a follow-up `lightflow_task_list` returns `{"tasks":[]}`.
- The daemon (`pid 14788`, `0.1.1`, `~/.lightflow`, port 8787) was left running and untouched throughout / after the run.

## Evidence: the herdr agent did the Tavily work (not the orchestrator)

- `hc ls` before the run showed `t1q`: agent `peri`, workspace `tavily-search / 1`, cwd `~/code/private/tavily-search`, `done`, turn 26. After the run: turn 30, still `done`.
- Four `hc send t1q --wait --timeout 420 "$(cat <node>-prompt.txt)"` calls, each returning a new turn: **27, 28, 29, 30** — one turn per node, monotonically increasing.
- `hc read t1q` shows each of those four turns reading the node's `-input.json`, doing the work, and ending with the literal reply `DONE` (e.g. the synthesize turn: `处理耗时 40s`, final line `DONE`).
- The output files were produced by `t1q` inside its own turns; `search-broad-output.json` mtime 09:50:44, `search-deep-output.json` 09:51:30, `extract-output.json` 09:52:23, `synthesize-output.json` 09:53:28 — each just before the corresponding plugin completion.
- The orchestrator never called `/search` or `/extract` as part of any node. The only direct gateway request in the whole session was a **pre-flight health probe** before starting the run (`POST /search {"query":"tokio","max_results":1}`) used to confirm the gateway was up; its response was never used as node data and is not in any upstream output.
- Payload discipline held: no Tavily JSON was pasted into the terminal. Each `t1q` prompt was one short Chinese sentence pointing at a file on the shared filesystem.

## Failures, retries, and validity

- **Corrective prompts:** none — all four outputs were valid JSON and passed type/limit validation on the first read (`results`/`sources`/`citations` arrays; `score` numbers; `content` ≤ 400 / ≤ 2000 chars; `confidence` ∈ {low, medium, high}; citation indices matched inline markers).
- **Rejections:** none.
- **Partial upstream failure:** `kerkour.com` extraction returned `404 page not found`. This was handled exactly as the `extract` node's instructions require: approve with the 2 successful documents and record the failure in `skipped`. It is a real-world source failure, not a Lightflow or herdr failure.
- **Orchestration note:** the DAG releases `search-broad` and `search-deep` in parallel, but a single herdr terminal forces serialization. The run is still correct (the `collect` join waited for both), but latency is additive rather than parallel. A true parallel run would need two herdr addresses (e.g. `t1q` and `t1t`).
- **Observation, not a bug:** the `search-broad` prompt/instructions point at the bundled helper `node scripts/tavily.mjs`; `scripts/tavily.mjs` does exist in this repo, but the worker used the direct HTTP endpoint path instead. Both are allowed by the instructions, and the results are real gateway output.

**Verdict: valid dogfood.** The full 7-node workflow ran end-to-end through the installed DSH plugin tools only, all four agent nodes were actually executed by the herdr `t1q` agent across four distinct turns (27–30), every upstream call hit the live Tavily gateway, no output was fabricated or rewritten, and the run finished `succeeded` with 7/7 nodes. The one source-level 404 was surfaced honestly in `skipped` rather than papered over.

## Artifacts

- Working files (inputs, prompts, outputs for all four nodes): `/tmp/lightflow-herdr/01a22a24-ff71-701d-9ee5-141914edb1ac/`
- This report: `docs/dogfood-report-herdr.md`
- Lightflow daemon: left running on `127.0.0.1:8787` (`~/.lightflow`)
- No git commit was made.
