# Tavily search helper

`scripts/tavily.mjs` is a zero-dependency Node 18+ CLI (global `fetch`) for the
Tavily-shaped JSON gateway used by the Lightflow dogfood workflow
[`examples/tavily-search.yaml`](../examples/tavily-search.yaml). That example calls
this exact gateway; no Tavily API key is needed because the gateway injects upstream
credentials itself.

- Base URL: `https://tavily.claude-code-best.win`
- Override with `TAVILY_BASE_URL` (trailing slashes are normalized).
- No auth headers, no shell invocation, no npm dependencies.

## Endpoints

Bodies and responses are Tavily-shaped JSON (`POST`, `Content-Type: application/json`).

| Endpoint   | Body                                                                 | Returns                                        |
| ---------- | -------------------------------------------------------------------- | ---------------------------------------------- |
| `/search`  | `{"query", "search_depth", "max_results", "include_answer"}`          | `query`, `answer`, `results[]`, `response_time` |
| `/extract` | `{"urls": ["..."], "extract_depth"}`                                  | `results[]`, `failed_results[]` (on failures)  |
| `/crawl`   | `{"url", "limit"}`                                                    | `base_url`, `results[]`                        |
| `/map`     | `{"url"}`                                                             | site URL map                                   |
| `/research`| Tavily research payload                                               | research report                                |

The CLI wraps the first three. `map` and `research` are available on the gateway but
are not exposed as subcommands; call them with `curl` if ever needed.

## Commands

Run from the repository root.

### Search

```bash
node scripts/tavily.mjs search "Model Context Protocol" --max-results 2
node scripts/tavily.mjs search "Deno 2.0" --max-results 2 --depth advanced --answer
```

- `--max-results N` — 1–20. Omit to get the gateway default, which is 10 results
  (observed; pass an explicit value if you need fewer).
- `--depth basic|advanced` — maps to `search_depth`. `advanced` costs more time to
  produce richer snippets; `--answer` sets `include_answer: true`.
- Only flags you pass are sent, plus `query`.

### Extract

```bash
node scripts/tavily.mjs extract https://modelcontextprotocol.io --depth basic
node scripts/tavily.mjs extract https://a.example https://b.example
```

- One or more URLs (`http`/`https` required; validated client-side).
- `--depth basic|advanced` — maps to `extract_depth`; advanced retries harder.

### Crawl

```bash
node scripts/tavily.mjs crawl https://modelcontextprotocol.io --limit 3
```

- Exactly one URL; `--limit N` (1–100) caps the number of pages returned.

## Response shape

`search`:

```json
{
  "query": "Model Context Protocol",
  "answer": "Generated answer string, or null when include_answer is false",
  "results": [
    {
      "title": "Model Context Protocol",
      "url": "https://en.wikipedia.org/wiki/Model_Context_Protocol",
      "content": "Snippet text …",
      "score": 0.8373541,
      "raw_content": null,
      "id": "1e53eb-00"
    }
  ],
  "images": [],
  "follow_up_questions": null,
  "response_time": 0.0,
  "request_id": "…"
}
```

`extract`:

```json
{
  "results": [
    {
      "url": "https://modelcontextprotocol.io",
      "title": "What is the Model Context Protocol (MCP)?",
      "raw_content": "Full page markdown …"
    }
  ],
  "failed_results": [{ "url": "…", "error": "…" }]
}
```

Notes:

- `answer` is `null` unless `--answer` is passed; treat it as a lead, not a source.
- `results[].content` is a snippet (search) and can be long. `score` is a float.
- `extract` populates `raw_content` (markdown) and may omit `content` entirely;
  fall back to `raw_content` when trimming.
- The gateway also returns `response_time` and `request_id`; both are informational.
- Failures come back as HTTP 400 with `{"detail":{"error":…}}`, not the canonical
  Tavily error envelope. The CLI converts any failure into the error shape below.

## Output, truncation, and size limits

The CLI pretty-prints the whole upstream payload (2-space indent) to stdout. That is
deliberate: agents get the exact JSON. Payloads can be large — a single extracted
page is often 3k–100k characters, and `--depth advanced --answer` snippets are longer
than `basic`. Trim before you put text into a prompt.

Prefer `jq` slicing so the JSON stays valid:

```bash
# Compact, content-free index of a search
node scripts/tavily.mjs search "Deno 2.0" --max-results 5 \
  | jq -c '.results[] | {title, url, score}'

# Cap snippet text at 400 chars (per result) and the answer at 1000
node scripts/tavily.mjs search "Deno 2.0" --depth advanced --answer --max-results 3 \
  | jq -c '{answer: (.answer // "" | .[0:1000]),
            results: [.results[] | {title, url, score, content: (.content // "" | .[0:400])}]}'

# Only the URLs, one per line
node scripts/tavily.mjs extract https://modelcontextprotocol.io | jq -r '.results[].url'
```

Character limits for the dogfood workflow: search `content` ≤ 400 chars per result,
extracted source text ≤ 2000 chars per document. When you must bound raw bytes
instead of fields, `head -c` is a blunt last resort — it can cut a JSON document and
make it unparseable. Use it only for diagnostics, and prefer `jq` above:

```bash
node scripts/tavily.mjs extract https://modelcontextprotocol.io \
  | jq -r '.results[0].raw_content' | head -c 2000
```

For an interactive look at just the first result, `jq '.results[0]'` keeps output
small without breaking JSON.

## Errors and exit codes

| Situation                          | stdout | stderr                                                          | Exit |
| ---------------------------------- | ------ | --------------------------------------------------------------- | ---- |
| Success                            | JSON   | —                                                               | 0    |
| Usage error (bad flag, no URL, …)  | —      | short `Error: …` + usage                                        | 2    |
| HTTP error                         | —      | `{"error":{"message":…,"status":N,"body":"<upstream>"}}`        | 1    |
| Network failure / 30s timeout      | —      | `{"error":{"message":"Network error …"}}` or `…timed out…`      | 1    |
| Upstream returned non-JSON         | —      | `{"error":{"message":…,"status":N,"body":"<upstream>"}}`        | 1    |

Example of an upstream 400 (`extract http://127.0.0.1:1`):

```bash
$ node scripts/tavily.mjs extract http://127.0.0.1:1 --depth basic; echo "exit=$?"
{"error":{"message":"HTTP 400 from /extract: All URLs failed validation.","status":400,"body":"{\"detail\":{…}}"}
exit=1
```

Every request is capped at 30 seconds with an `AbortController`; the `fetch` is
aborted and reported as `Request to /search timed out after 30000ms`.

## Quirks worth knowing

- Errors use `{"detail":{"error":"…"}}` (FastAPI-style), not `{"detail":"…"}`;
  `upstreamMessage()` in the script handles both, and the CLI still wraps everything
  in `{"error":{"message":…}}`.
- `extract` rejects non-public URLs such as `http://127.0.0.1:1` with HTTP 400 and a
  `failed_results` list rather than a successful empty response.
- `answer` is present but `null` unless requested; `--answer` is the only way to get
  a generated answer.
- Omitting `max_results` yields the gateway default of 10 results, not Tavily's
  documented 5 — pass `--max-results` explicitly in workflows.
- `response_time` is frequently `0.0`; do not use it for latency budgeting — measure
  wall clock instead.
- Gateway latency for `/search` is typically ~1s; `advanced` and `extract` take
  longer, which is why the CLI cap is 30s.
