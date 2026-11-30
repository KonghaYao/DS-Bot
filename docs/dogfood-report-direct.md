# Lightflow DSH Plugin — Dogfood Report (direct-call variant, superseded)

> **Superseded by [`dogfood-report.md`](dogfood-report.md).** In this first run the
> orchestrating agent called the Tavily gateway itself. The intended dogfood is
> the later run, where the Tavily work is delegated to the long-lived herdr
> `t1q` agent. This file remains as evidence that the DSH plugin tools drove a
> complete run; use the later report for the canonical flow.

**Date:** 2026-11-30 (Asia/Shanghai, UTC+08:00)
**Run ID:** `01a22a1b-9f25-7280-9aaf-3a203c089179`
**Workflow:** `tavily-research` (version 1, hash `6c30a56b59a945ec1997696536ee99275a9c8a770ffa8f1ee9b011d8f167119a`)
**Input:** `{"query":"What is the Model Context Protocol and how does it work?","max_results":4}`
**UI URL:** http://127.0.0.1:8787/#/runs/01a22a1b-9f25-7280-9aaf-3a203c089179

The workflow was defined and driven entirely through the installed `@local/dsh-lightflow` DSH plugin tools. No CLI fallback was needed and no fabricated results were used; every Tavily call below actually ran against `https://tavily.claude-code-best.win`.

## Plugin tools called (in order)

| # | Tool | Result |
|---|------|--------|
| 1 | `lightflow_workflow_list` | `{"workflows":[]}` before definition |
| 2 | `lightflow_workflow_define` | created `tavily-research` v1, 7 nodes, `created:true` |
| 3 | `lightflow_run_start` | run `01a22a1b-9f25-7280-9aaf-3a203c089179`, status `running` |
| 4 | `lightflow_task_list` | 2 waiting: search-broad, search-deep |
| 5 | `lightflow_task_show` | search-broad (`01a22a1b-9f26-7176-90b5-d2160038e366`) |
| 6 | `lightflow_task_show` | search-deep (`01a22a1b-9f26-7176-90b5-d217d5816947`) |
| 7 | `lightflow_task_complete` | search-broad, `approve`, actor `dsh-dogfood-agent` |
| 8 | `lightflow_task_complete` | search-deep, `approve`, actor `dsh-dogfood-agent` |
| 9 | `lightflow_task_list` | 1 waiting: extract |
| 10 | `lightflow_task_show` | extract (`01a22a1b-9f26-7176-90b5-d2191e8582b4`) |
| 11 | `lightflow_task_complete` | extract, `approve`, actor `dsh-dogfood-agent` |
| 12 | `lightflow_task_list` | 1 waiting: synthesize |
| 13 | `lightflow_task_show` | synthesize (`01a22a1b-9f26-7176-90b5-d21a14483f41`) |
| 14 | `lightflow_task_complete` | synthesize, `approve`, actor `dsh-dogfood-agent` |
| 15 | `lightflow_run_show` | `succeeded`, 7/7 nodes succeeded |
| 16 | `lightflow_task_list` | `{"tasks":[]}` — none remain |
| 17 | `lightflow_workflow_list` | confirms `tavily-research` v1, one succeeded run |

**Agent task completion order (UTC):**

1. `search-broad` — task `01a22a1b-9f26-7176-90b5-d2160038e366` — completed 2026-11-30T01:40:07.797Z
2. `search-deep` — task `01a22a1b-9f26-7176-90b5-d217d5816947` — completed 2026-11-30T01:40:11.857Z
3. `extract` — task `01a22a1b-9f26-7176-90b5-d2191e8582b4` — completed 2026-11-30T01:40:46.947Z
4. `synthesize` — task `01a22a1b-9f26-7176-90b5-d21a14483f41` — completed 2026-11-30T01:41:15.176Z

Non-agent nodes: `start` (`…d21586868209`), `collect` (`…d2189d91f533`), `finish` (`…d21bc4c530a5`) all succeeded.

## Task outputs

### 1. search-broad — 4 results kept (gateway returned 5)

Basic Tavily search, `max_results=4`, content trimmed to 400 chars each:

| # | Title | URL | Score |
|---|-------|-----|-------|
| 1 | What is MCP (Model Context Protocol) & How Does it Work? | https://www.eonesolutions.com/blog/what-is-mcp-and-how-does-it-work | 0.8253 |
| 2 | Understanding Model Context Protocol (MCP): A Full Deep Dive + Working Code — Part 1 | https://medium.com/ai-cloud-lab/model-context-protocol-mcp-with-ollama-a-full-deep-dive-working-code-part-1-81a3bb6d16b3 | 0.8239 |
| 3 | Model Context Protocol - MLOps Dictionary \| Hopsworks | https://www.hopsworks.ai/dictionary/model-context-protocol | 0.8043 |
| 4 | Model Context Protocol: definition, examples and sources \| Protologue | https://protologue.com/t/model-context-protocol | 0.8026 |

### 2. search-deep — 3 results + non-null generated answer

Advanced search, `max_results=min(3,4)=3`, `include_answer=true`, content trimmed to 400 chars each:

| # | Title | URL | Score |
|---|-------|-----|-------|
| 1 | Understanding Model Context Protocol (MCP): A Full Deep Dive + Working Code — Part 1 | https://medium.com/ai-cloud-lab/model-context-protocol-mcp-with-ollama-a-full-deep-dive-working-code-part-1-81a3bb6d16b3 | 0.8505 |
| 2 | What is the Model Context Protocol (MCP)? \| Databricks | https://www.databricks.com/blog/what-is-model-context-protocol | 0.8384 |
| 3 | What is MCP (Model Context Protocol)? - by Paolo Perrone | https://theaiengineer.substack.com/p/what-is-mcp | 0.8371 |

The gateway's generated `answer` was non-null and was passed through verbatim (692 chars): it describes MCP as an open standard for LLMs to reach external tools/data, notes the host/client/server roles and JSON-RPC 2.0, and emphasizes reduced vendor lock-in.

### 3. extract — 3/3 URLs extracted, 0 skipped

Selected (deduplicated; the Medium article appeared in both searches; Databricks and The AI Engineer came from the deep pass):

1. https://medium.com/ai-cloud-lab/model-context-protocol-mcp-with-ollama-a-full-deep-dive-working-code-part-1-81a3bb6d16b3
2. https://www.databricks.com/blog/what-is-model-context-protocol
3. https://theaiengineer.substack.com/p/what-is-mcp

The gateway returned all three documents with empty `content` but populated `raw_content`; per the task instructions `raw_content` was used, stripped of markdown/nav noise, and capped at 2000 characters per document (each excerpt is approximately 2000 chars).

### 4. synthesize — brief, 320 words (limit 400), confidence `medium`

> The Model Context Protocol (MCP) is an open standard that gives AI applications a uniform way to connect to external tools, data sources, and services — often described as "USB-C for AI" [2][3]. Rather than every AI app building a bespoke connector to every service (the N×M integration problem), each client and each server implements MCP once, reducing integrations to N+M [2].
>
> MCP uses a client–server architecture with three roles. The host is the AI application (such as an IDE or chat client) that coordinates interactions; the client lives inside the host and maintains a one-to-one connection to a server, handling session lifecycle and transport; the server exposes capabilities such as file access, database queries, or API calls [1][2][3]. Communication is message-driven and bidirectional over JSON-RPC 2.0 [2][3], letting servers stream partial results and send notifications in addition to returning responses [2]. Databricks notes remote transports should use TLS, while local STDIO suits embedded components [2].
>
> Servers publish three main kinds of primitives: tools (actions the model can invoke, with JSON Schema-defined inputs), resources (data the model can read, such as files or database rows), and prompts (reusable templates) [2][3]. At runtime a model can discover available tools, read their input/output schemas, construct a structured JSON call, and receive a structured reply [1]. This runtime discovery is what separates MCP from hard-coded function calling: tools become discoverable and reusable across models, and the host decides when to invoke them [2][3].
>
> Practical caveats matter. MCP adds architectural complexity — a server to run, a connection to manage, and a security surface to audit — and may be overkill for a single model with a few tools [3]. Because servers can hold broad access to files and APIs, least-privilege tool permissions, input validation, rate limiting, audit logging, and defenses against tool poisoning are important [2][3]. Overall, MCP standardizes context and action access so the same integrations work across many AI applications [2].

**Citations:**

| Index | Title | URL |
|-------|-------|-----|
| 1 | Understanding Model Context Protocol (MCP): A Full Deep Dive + Working Code — Part 1 | https://medium.com/ai-cloud-lab/model-context-protocol-mcp-with-ollama-a-full-deep-dive-working-code-part-1-81a3bb6d16b3 |
| 2 | What is the Model Context Protocol (MCP)? \| Databricks | https://www.databricks.com/blog/what-is-model-context-protocol |
| 3 | What is MCP (Model Context Protocol)? - by Paolo Perrone | https://theaiengineer.substack.com/p/what-is-mcp |

Confidence is `medium`: the three sources agree on the architecture and mechanics, but all are secondary explainers — no official `modelcontextprotocol.io` specification page appeared in the search results, so exact spec details (versioned transports, lifecycle handshake) were not verified against the primary document.

## Final run verification

`lightflow_run_show` for `01a22a1b-9f25-7280-9aaf-3a203c089179`:

```json
{
  "status": "succeeded",
  "workflow": "tavily-research",
  "workflow_version": 1,
  "created_at": "2026-11-30T01:39:43.013Z",
  "ended_at": "2026-11-30T01:41:15.176Z",
  "error": null,
  "progress": {
    "total": 7, "pending": 0, "waiting": 0,
    "succeeded": 7, "failed": 0, "skipped": 0, "cancelled": 0
  }
}
```

All seven nodes (`start`, `search-broad`, `search-deep`, `collect`, `extract`, `synthesize`, `finish`) are `succeeded`; the final `lightflow_task_list` returned an empty `tasks` array. The daemon was left running on 127.0.0.1:8787 for inspection.

## Problems encountered and plugin assessment

- **No plugin defects found.** All nine advertised Lightflow plugin tools were present, and every call returned well-formed JSON matching the documented shapes. `workflow_define` correctly reported `created:true`; `run_start` accepted the input and returned the run id immediately; `task_list`/`task_show` exposed instructions, upstream outputs, and `reply_spec`; `task_complete` accepted outputs that matched each `reply_spec` and recorded the decision, summary, actor, and output; `run_show` reported the terminal status and per-node timeline.
- **No fallback required.** The CLI (`target/release/lightflow --json …`) and direct `curl` were never used. All workflow operations went through the plugin; Tavily calls went through the documented `scripts/tavily.mjs` helper as the task instructions specify.
- **Gateway data quality (not a plugin issue):** the broad search returned one weak/off-topic result — Hopsworks' MLOps dictionary, which defines MCP as metadata exchange for ML models rather than Anthropic's protocol — and one marketing blog. The deep search was stronger. The best sources (Databricks, The AI Engineer, the Medium deep dive) were selected for extraction, and no citation was invented; the brief's `medium` confidence reflects the secondary-source base.
- **`/extract` response shape:** all three documents came back with empty `content` and populated `raw_content`. This is exactly the fallback the workflow instructions anticipate; it was handled and noted, and no data was fabricated.
- **Daemon health probe:** `GET /health` returns a JSON 404 (`route not found`), so health must be inferred from successful API calls; this is a Lightflow routing detail, not a plugin failure.
- `lightflow_workflow_list` legitimately returned an empty list before the workflow existed; the same call would now report `tavily-research` v1.

**Verdict:** the DSH Lightflow plugin performed correctly end-to-end for define → start → wait → inspect → complete → verify, including a join-gated DAG, and the run completed with all 7 nodes succeeded.
