/**
 * Lightflow CLI client.
 *
 * Every tool invocation runs the local `lightflow` executable once in `--json`
 * mode. There is no shell: arguments are passed as an array, and YAML or JSON
 * payloads travel over stdin. The CLI auto-starts a daemon for
 * workflow/run/task commands; this module never starts a daemon directly.
 */
import { LIGHTFLOW_RELEASE } from '../../shared/lightflow-release.js';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const MAX_BUFFER = 10 * 1024 * 1024;
const TIMEOUT_MS = 60_000;
const MAX_ERROR_TEXT = 4000;
const MAX_JSON_SNIPPET = 300;
/**
 * Common places a `lightflow` executable ends up on developer machines.
 * Checked after an explicit config/env path and before PATH, because the DSH
 * process often does not inherit a login shell's PATH (mise shims, ~/.local/bin).
 */
function commonBinaries() {
    const home = homedir();
    return [
        join(home, '.local', 'bin', 'lightflow'),
        join(home, '.local', 'share', 'mise', 'shims', 'lightflow'),
        join(home, '.cargo', 'bin', 'lightflow'),
        '/opt/homebrew/bin/lightflow',
        '/usr/local/bin/lightflow',
    ];
}
/**
 * Resolve the CLI executable without assuming a login shell's PATH.
 *
 * Precedence: bundle config `binary`, `LIGHTFLOW_BIN`, common install
 * locations, then the bare `lightflow` name (PATH lookup by the child process).
 */
export function resolveBinary(config) {
    const configured = typeof config?.binary === 'string' ? config.binary.trim() : '';
    if (configured !== '')
        return configured;
    const fromEnv = typeof process.env.LIGHTFLOW_BIN === 'string' ? process.env.LIGHTFLOW_BIN.trim() : '';
    if (fromEnv !== '')
        return fromEnv;
    for (const candidate of commonBinaries()) {
        if (existsSync(candidate))
            return candidate;
    }
    return 'lightflow';
}
/**
 * Build a client from the bundle row's config.
 *
 * `binary` falls back to LIGHTFLOW_BIN, common install locations, and then
 * `lightflow` on PATH. `dataDir` falls back to LIGHTFLOW_HOME; when both are
 * empty the CLI uses its own default (`~/.lightflow`) and no `--data-dir` flag
 * is sent.
 */
export function createClient(config) {
    const binaryPath = () => resolveBinary(config);
    const dataDir = config?.dataDir || process.env.LIGHTFLOW_HOME || '';
    return {
        platform: process.platform,
        // Recheck the user bin directory after an install without restarting DSH.
        get binary() { return binaryPath(); },
        dataDir,
        /**
         * Run one CLI subcommand and return its parsed JSON value.
         *
         * @param {string[]} subcommand e.g. ['task', 'list', '--run', id]
         * @param {string} [input] text written to stdin; omit when unused
         * @param {{ timeoutMs?: number }} [options] per-call timeout; defaults to 60 s.
         *   Read-only probes pass a tighter budget so the summary route stays responsive.
         */
        run(subcommand, input, { timeoutMs = TIMEOUT_MS } = {}) {
            const args = [
                '--json',
                ...(dataDir ? ['--data-dir', dataDir] : []),
                ...subcommand,
            ];
            const binary = binaryPath();
            let stdout;
            try {
                stdout = execFileSync(binary, args, {
                    encoding: 'utf8',
                    maxBuffer: MAX_BUFFER,
                    timeout: timeoutMs,
                    // Capture stderr without also echoing it to the DSH host's stderr.
                    stdio: ['pipe', 'pipe', 'pipe'],
                    ...(input === undefined ? {} : { input }),
                });
            }
            catch (error) {
                throw cliError(error, binary, subcommand, timeoutMs);
            }
            return parseSuccess(stdout, subcommand);
        },
    };
}
function parseSuccess(stdout, subcommand) {
    const text = asText(stdout).replace(/^\uFEFF/, '').trim();
    if (text === '') {
        throw new Error(`lightflow ${subcommand.join(' ')} produced no JSON output`);
    }
    try {
        return JSON.parse(text);
    }
    catch {
        throw new Error(`lightflow ${subcommand.join(' ')} returned invalid JSON: ${truncate(text, MAX_JSON_SNIPPET)}`);
    }
}
function cliError(error, binary, subcommand, timeoutMs = TIMEOUT_MS) {
    const label = `lightflow ${subcommand.join(' ')}`;
    if (error?.code === 'ENOENT') {
        return Object.assign(new Error(`cannot execute Lightflow binary "${binary}": not found. `
            + `Download the matching Lightflow 0.5.0 archive from ${LIGHTFLOW_RELEASE}, verify SHA256SUMS, `
            + 'and extract the executable to ~/.local/bin/lightflow on the DSH host, '
            + 'or set the bundle config `binary` / LIGHTFLOW_BIN.'), { code: 'ENOENT' });
    }
    if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        return new Error(`${label} produced more than 10 MiB of output.`);
    }
    const stderr = asText(error?.stderr);
    const stdout = asText(error?.stdout);
    // In --json mode the CLI writes a JSON error envelope to stderr. Prefer its
    // message (plus field-level details) over raw stderr, and also try stdout so
    // a future CLI writing errors there keeps working.
    const jsonMessage = jsonErrorMessage(stderr) ?? jsonErrorMessage(stdout);
    if (jsonMessage)
        return new Error(jsonMessage);
    const text = stderr.trim() || stdout.trim();
    if (text) {
        return new Error(`${label} failed: ${truncate(text, MAX_ERROR_TEXT)}`);
    }
    if (error?.signal) {
        const seconds = Math.max(1, Math.round(timeoutMs / 1000));
        const hint = error.signal === 'SIGTERM' ? ` (possibly the ${seconds} s timeout)` : '';
        return new Error(`${label} was terminated by ${error.signal}${hint}.`);
    }
    return new Error(`${label} failed: ${error?.message ?? String(error)}`);
}
/** Read `error.message` (and details) from a CLI JSON error envelope. */
function jsonErrorMessage(text) {
    const parsed = parseJsonLoose(text);
    if (!parsed || typeof parsed !== 'object')
        return null;
    const envelope = parsed.error;
    const message = typeof envelope?.message === 'string'
        ? envelope.message
        : typeof parsed.message === 'string'
            ? parsed.message
            : '';
    if (!message)
        return null;
    const details = Array.isArray(envelope?.details) ? envelope.details : [];
    const suffixes = details
        .slice(0, 5)
        .map((detail) => {
        if (!detail || typeof detail !== 'object')
            return null;
        const path = typeof detail.path === 'string' ? detail.path : '';
        const detailMessage = typeof detail.message === 'string' ? detail.message : '';
        if (!detailMessage)
            return null;
        return path ? `${path}: ${detailMessage}` : detailMessage;
    })
        .filter(Boolean);
    return suffixes.length === 0 ? message : `${message} (${suffixes.join('; ')})`;
}
/** Parse a JSON document, tolerating log lines around it. */
function parseJsonLoose(text) {
    const trimmed = text.trim();
    if (trimmed === '')
        return null;
    const candidates = [trimmed, ...trimmed.split(/\r?\n/).reverse()];
    for (const candidate of candidates) {
        const line = candidate.trim();
        if (!line.startsWith('{'))
            continue;
        try {
            return JSON.parse(line);
        }
        catch {
            // Try the next candidate.
        }
    }
    return null;
}
function asText(value) {
    if (typeof value === 'string')
        return value;
    if (Buffer.isBuffer(value))
        return value.toString('utf8');
    return '';
}
function truncate(text, max) {
    return text.length <= max ? text : `${text.slice(0, max)}…`;
}
