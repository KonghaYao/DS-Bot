/**
 * Workflow topology + per-run node statuses for the right-sidebar graph panel.
 *
 * Read-only: every call starts with `status`, which never auto-starts a daemon.
 * The definition comes from `workflow show NAME`, the run selector from
 * `run list --workflow NAME`, and node statuses from `run show ID`.
 *
 * Results are cached briefly (2 s) per client and per requested
 * `workflow` + `run` pair, so several panel polls and browser tabs collapse
 * into one probe.
 */
const CACHE_MS = 2_000;
// A read-only probe must not hold the HTTP response for the CLI's 60 s budget.
const STATUS_TIMEOUT_MS = 5_000;
const QUERY_TIMEOUT_MS = 10_000;
// The CLI's documented default port, used only if `status` omits its own.
const DEFAULT_PORT = 8787;
/** Per-client, per-query cached result: `{ status, body }` and its expiry. */
const caches = new WeakMap();
/**
 * Read a workflow graph, optionally for one run.
 *
 * Returns an HTTP-shaped result instead of throwing:
 * - `200` with the graph, or `{ running: false, error }` when the daemon is down,
 * - `404` for an unknown workflow or run,
 * - `400` for a run owned by another workflow,
 * - `500` for an unexpected CLI failure.
 *
 * @param {{ run: (subcommand: string[], input?: string, options?: { timeoutMs?: number }) => unknown }} client
 *   A Lightflow client built by `createClient`.
 * @param {{ workflow?: string, run?: string }} [query] requested workflow and run.
 * @returns {{ status: number, body: Record<string, unknown> }}
 */
export function readGraph(client, query = {}) {
    const workflow = normalize(query?.workflow);
    const run = normalize(query?.run);
    const key = `${workflow ?? ''}\u0000${run ?? ''}`;
    const cacheable = client !== null && (typeof client === 'object' || typeof client === 'function');
    if (!cacheable)
        return computeGraph(client, { workflow, run });
    let entries = caches.get(client);
    if (entries === undefined) {
        entries = new Map();
        caches.set(client, entries);
    }
    const cached = entries.get(key);
    if (cached !== undefined && cached.expiresAt > Date.now())
        return cached.result;
    const result = computeGraph(client, { workflow, run });
    entries.set(key, { expiresAt: Date.now() + CACHE_MS, result });
    return result;
}
/** Build the result once; every throw becomes a JSON-shaped failure. */
function computeGraph(client, { workflow: requestedWorkflow, run: requestedRun }) {
    const generated_at = new Date().toISOString();
    let health;
    try {
        health = client.run(['status'], undefined, { timeoutMs: STATUS_TIMEOUT_MS });
    }
    catch (error) {
        return { status: 200, body: { running: false, generated_at, error: messageOf(error) } };
    }
    if (health === null || typeof health !== 'object' || Array.isArray(health)) {
        return { status: 500, body: { generated_at, error: 'lightflow status returned no JSON object' } };
    }
    const ui_url = `http://127.0.0.1:${toPort(health.port)}/`;
    let workflows;
    try {
        workflows = asList(client.run(['workflow', 'list'], undefined, { timeoutMs: QUERY_TIMEOUT_MS }), 'workflows');
    }
    catch (error) {
        return { status: 500, body: { generated_at, error: messageOf(error) } };
    }
    const names = workflows
        .map((workflow) => workflow?.name)
        .filter((name) => typeof name === 'string' && name !== '');
    let workflowName = requestedWorkflow;
    if (workflowName === undefined)
        workflowName = names[0];
    if (workflowName === undefined) {
        return {
            status: 200,
            body: { generated_at, ui_url, workflow: null, definition: null, run: null, runs: [] },
        };
    }
    if (!names.includes(workflowName)) {
        return { status: 404, body: { generated_at, error: `unknown workflow: ${workflowName}` } };
    }
    let detail;
    try {
        detail = client.run(['workflow', 'show', workflowName], undefined, { timeoutMs: QUERY_TIMEOUT_MS });
    }
    catch (error) {
        return { status: 500, body: { generated_at, error: messageOf(error) } };
    }
    let runRows;
    try {
        runRows = asList(client.run(['run', 'list', '--workflow', workflowName], undefined, { timeoutMs: QUERY_TIMEOUT_MS }), 'runs');
    }
    catch (error) {
        return { status: 500, body: { generated_at, error: messageOf(error) } };
    }
    const sorted = sortRuns(runRows);
    const runs = sorted
        .filter((row) => typeof row?.id === 'string' && row.id !== '')
        .map((row) => trimRunRow(row));
    let chosenId = requestedRun;
    let chosenDetail;
    if (chosenId !== undefined) {
        const listed = runs.find((row) => row.id === chosenId);
        if (listed === undefined) {
            // Not in this workflow's list: it may belong elsewhere (400) or not exist (404).
            let other;
            try {
                other = client.run(['run', 'show', chosenId], undefined, { timeoutMs: QUERY_TIMEOUT_MS });
            }
            catch {
                return { status: 404, body: { generated_at, error: `unknown run: ${chosenId}` } };
            }
            const owner = typeof other?.workflow === 'string' ? other.workflow : '';
            if (owner !== workflowName) {
                return {
                    status: 400,
                    body: {
                        generated_at,
                        error: `run ${chosenId} belongs to workflow ${owner === '' ? '(unknown)' : owner}, not ${workflowName}`,
                    },
                };
            }
            chosenDetail = other;
        }
    }
    else {
        const running = runs.find((row) => row.status === 'running');
        chosenId = running?.id ?? runs[0]?.id;
    }
    if (chosenId !== undefined && chosenDetail === undefined) {
        try {
            chosenDetail = client.run(['run', 'show', chosenId], undefined, { timeoutMs: QUERY_TIMEOUT_MS });
        }
        catch (error) {
            // A listed run that cannot be read is a server problem, not a bad request.
            return { status: 500, body: { generated_at, error: messageOf(error) } };
        }
    }
    return {
        status: 200,
        body: {
            generated_at,
            ui_url,
            workflow: {
                name: workflowName,
                description: typeof detail?.description === 'string' ? detail.description : null,
                latest_version: numberOrNull(detail?.latest_version),
            },
            definition: definitionOf(detail),
            run: chosenId === undefined ? null : runDetailOf(chosenDetail, chosenId),
            runs,
        },
    };
}
/** Keep only the definition topology the graph draws, plus what the node detail shows. */
function definitionOf(detail) {
    const definition = detail?.definition;
    const nodes = asList(definition?.nodes).map((node) => ({
        id: textOf(node?.id),
        type: textOf(node?.type),
        title: textOf(node?.title),
        needs: stringList(node?.needs),
        iterations: Number.isInteger(node?.iterations) && node.iterations > 0 ? node.iterations : null,
        mode: typeof node?.mode === 'string' ? node.mode : null,
        join: typeof node?.join === 'string' ? node.join : null,
        on_failure: typeof node?.on_failure === 'string' ? node.on_failure : null,
        instructions: typeof node?.instructions === 'string' ? node.instructions : null,
    }));
    const policy = definition?.policy !== null && typeof definition?.policy === 'object' && !Array.isArray(definition.policy)
        ? definition.policy
        : {};
    return { policy, nodes };
}
/** Keep the run fields the selector and the canvas need. */
function trimRunRow(row) {
    return {
        id: textOf(row?.id),
        description: typeof row?.description === 'string' ? row.description : null,
        status: textOf(row?.status),
        created_at: textOf(row?.created_at),
        ended_at: typeof row?.ended_at === 'string' ? row.ended_at : null,
    };
}
/** Shape `run show` into the graph's run node list, field names kept for the node detail. */
function runDetailOf(detail, fallbackId) {
    return {
        id: typeof detail?.id === 'string' && detail.id !== '' ? detail.id : fallbackId,
        description: typeof detail?.description === 'string' ? detail.description : null,
        status: textOf(detail?.status),
        progress: detail?.progress !== null && typeof detail.progress === 'object' ? detail.progress : null,
        created_at: textOf(detail?.created_at),
        ended_at: typeof detail?.ended_at === 'string' ? detail.ended_at : null,
        nodes: asList(detail?.nodes).map((node) => ({
            node_id: textOf(node?.node_id),
            type: textOf(node?.type),
            title: textOf(node?.title),
            status: textOf(node?.status),
            needs: stringList(node?.needs),
            task_id: textOf(node?.task_id),
            join: typeof node?.join === 'string' ? node.join : null,
            on_failure: typeof node?.on_failure === 'string' ? node.on_failure : null,
            instructions: typeof node?.instructions === 'string' ? node.instructions : null,
            output_fields: node?.output_fields ?? null,
            decision: node?.decision ?? null,
            summary: node?.summary ?? null,
            content: typeof node?.content === 'string' ? node.content : null,
            output: node?.output ?? null,
            actor: typeof node?.actor === 'string' ? node.actor : null,
            error: typeof node?.error === 'string' ? node.error : null,
            waiting_since: typeof node?.waiting_since === 'string' ? node.waiting_since : null,
            not_before: typeof node?.not_before === 'string' ? node.not_before : null,
            completed_at: typeof node?.completed_at === 'string' ? node.completed_at : null,
        })),
    };
}
/** Newest first; a missing or invalid timestamp keeps its position after dated rows. */
function sortRuns(rows) {
    return [...rows].sort((left, right) => {
        const a = Date.parse(textOf(left?.created_at));
        const b = Date.parse(textOf(right?.created_at));
        if (Number.isNaN(a) && Number.isNaN(b))
            return 0;
        if (Number.isNaN(a))
            return 1;
        if (Number.isNaN(b))
            return -1;
        return b - a;
    });
}
/** Accept the documented bare array and the wrapped form a future CLI may use. */
function asList(value, key) {
    if (Array.isArray(value))
        return value;
    if (value !== null && typeof value === 'object' && Array.isArray(value[key]))
        return value[key];
    return [];
}
function stringList(value) {
    return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item !== '') : [];
}
function normalize(value) {
    if (typeof value !== 'string')
        return undefined;
    const text = value.trim();
    return text === '' ? undefined : text;
}
function textOf(value) {
    return typeof value === 'string' ? value : '';
}
function numberOrNull(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}
function toPort(value) {
    const port = Number(value);
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : DEFAULT_PORT;
}
function messageOf(error) {
    return typeof error?.message === 'string' && error.message !== '' ? error.message : String(error);
}
