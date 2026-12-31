/**
 * Global snapshot of the local Lightflow daemon, for the right-sidebar panel.
 *
 * Everything here is read-only. `status` never starts a daemon, so polling the
 * summary while Lightflow is idle is free; the `workflow list` and `run list`
 * calls reuse the running daemon instead of starting one.
 *
 * The result is cached briefly (2 s) because every browser tab polls this route
 * every 5 s, and a burst of tabs must not multiply CLI executions.
 */
const CACHE_MS = 2_000;
// A read-only probe must not hold the HTTP response for the CLI's 60 s budget.
const STATUS_TIMEOUT_MS = 5_000;
const LIST_TIMEOUT_MS = 10_000;
// The CLI's documented default port, used only if `status` omits its own.
const DEFAULT_PORT = 8787;
/** Per-client cached computation: the value and the instant it stops being authoritative. */
const caches = new WeakMap();
export function resetSummary(client) { caches.delete(client); }
/**
 * Read the daemon's global state.
 *
 * A stopped daemon is a normal answer, not an error: `status` throws when no
 * runtime file exists, and that throw becomes `{ running: false, error }`.
 *
 * @param {{ run: (subcommand: string[], input?: string, options?: { timeoutMs?: number }) => unknown }} client
 *   A Lightflow client built by `createClient`.
 * @returns {{
 *   running: boolean,
 *   generated_at: string,
 *   error?: string,
 *   host?: string,
 *   reason?: 'missing' | 'stopped' | 'unavailable',
 *   daemon?: { version: string, pid: number | null, port: number, started_at: string, data_dir: string },
 *   ui_url?: string,
 *   workflows?: unknown[],
 *   runs?: unknown[],
 *   counts?: { workflows: number, runs: number, running: number, waiting: number },
 * }} the global summary; `error` is present when the daemon is down or a list call failed.
 */
export function readSummary(client) {
    const cacheable = client !== null && (typeof client === 'object' || typeof client === 'function');
    const now = Date.now();
    const cached = cacheable ? caches.get(client) : undefined;
    if (cached !== undefined && cached.expiresAt > now)
        return cached.value;
    const value = computeSummary(client);
    if (cacheable)
        caches.set(client, { expiresAt: Date.now() + CACHE_MS, value });
    return value;
}
/** Probe the daemon once and aggregate the lists; never throws. */
function computeSummary(client) {
    const generated_at = new Date().toISOString();
    let health;
    try {
        health = client.run(['status'], undefined, { timeoutMs: STATUS_TIMEOUT_MS });
    }
    catch (error) {
        const message = messageOf(error);
        // Lightflow 0.5.0 uses the generic internal_error code for a missing runtime file.
        const reason = error?.code === 'ENOENT' ? 'missing'
            : /^daemon is not running\b/.test(message) ? 'stopped' : 'unavailable';
        const summary = { running: false, generated_at, error: message, reason };
        // The browser may be on macOS while DSH is running inside a Linux workspace.
        if (reason === 'missing') summary.host = `${process.platform}-${process.arch}`;
        return summary;
    }
    if (health === null || typeof health !== 'object' || Array.isArray(health)) {
        return { running: false, generated_at, error: 'lightflow status returned no JSON object' };
    }
    const port = toPort(health.port);
    let listError;
    let workflows = [];
    let runs = [];
    try {
        workflows = asList(client.run(['workflow', 'list'], undefined, { timeoutMs: LIST_TIMEOUT_MS }), 'workflows');
    }
    catch (error) {
        listError = messageOf(error);
    }
    try {
        runs = asList(client.run(['run', 'list'], undefined, { timeoutMs: LIST_TIMEOUT_MS }), 'runs');
    }
    catch (error) {
        listError = listError ?? messageOf(error);
    }
    const waiting = runs.reduce((sum, run) => sum + toCount(run?.progress?.waiting), 0);
    const running = runs.filter((run) => run?.status === 'running').length;
    const summary = {
        running: true,
        generated_at,
        daemon: {
            version: textOf(health.version),
            pid: Number.isFinite(Number(health.pid)) ? Number(health.pid) : null,
            port,
            started_at: textOf(health.started_at),
            data_dir: textOf(health.data_dir),
        },
        ui_url: `http://127.0.0.1:${port}/`,
        workflows,
        runs,
        counts: {
            workflows: workflows.length,
            runs: runs.length,
            running,
            waiting,
        },
    };
    // A stopped daemon already returned above; a list failure means the daemon
    // answered but the store could not be read, so report it beside the data.
    if (listError !== undefined)
        summary.error = listError;
    return summary;
}
/** Accept the documented bare array and the wrapped form a future CLI may use. */
function asList(value, key) {
    if (Array.isArray(value))
        return value;
    if (value !== null && typeof value === 'object' && Array.isArray(value[key]))
        return value[key];
    return [];
}
/** A port the UI link can carry, falling back to the CLI default. */
function toPort(value) {
    const port = Number(value);
    return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : DEFAULT_PORT;
}
function toCount(value) {
    const count = Number(value);
    return Number.isFinite(count) && count > 0 ? count : 0;
}
function textOf(value) {
    return typeof value === 'string' ? value : '';
}
function messageOf(error) {
    return typeof error?.message === 'string' && error.message !== '' ? error.message : String(error);
}
