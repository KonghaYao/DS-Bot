#!/usr/bin/env node
/**
 * Zero-dependency CLI for the Tavily-shaped gateway.
 *
 *   node scripts/tavily.mjs search <query> [--max-results N] [--depth basic|advanced] [--answer]
 *   node scripts/tavily.mjs extract <url...> [--depth basic|advanced]
 *   node scripts/tavily.mjs crawl <url> [--limit N]
 *
 * Base URL: TAVILY_BASE_URL, default https://tavily.claude-code-best.win
 * Success: pretty JSON on stdout, exit 0.
 * HTTP/network error: {"error":{"message":"..."}} on stderr, exit 1.
 * Usage error: short message, exit 2.
 */

const DEFAULT_BASE_URL = "https://tavily.claude-code-best.win";
const TIMEOUT_MS = 30_000;

const USAGE = `Usage:
  node scripts/tavily.mjs search <query> [--max-results N] [--depth basic|advanced] [--answer]
  node scripts/tavily.mjs extract <url...> [--depth basic|advanced]
  node scripts/tavily.mjs crawl <url> [--limit N]

Env:
  TAVILY_BASE_URL   gateway base URL (default ${DEFAULT_BASE_URL})`;

function usageError(message) {
  const err = new Error(message);
  err.usage = true;
  return err;
}

function resolveBaseUrl() {
  const raw = (process.env.TAVILY_BASE_URL || DEFAULT_BASE_URL).trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw usageError(`TAVILY_BASE_URL is not a valid URL: ${raw}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw usageError(`TAVILY_BASE_URL must be http(s): ${raw}`);
  }
  return url.toString().replace(/\/+$/, "");
}

/** Parse `--flag value` / `--flag=value` / boolean flags, collecting positionals. */
function parseArgs(argv, spec) {
  const flags = Object.create(null);
  const positionals = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];

    if (token === "--help" || token === "-h") {
      flags.help = true;
      continue;
    }
    if (token === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!token.startsWith("-") || token === "-") {
      positionals.push(token);
      continue;
    }

    const eq = token.indexOf("=");
    const name = eq === -1 ? token.slice(2) : token.slice(2, eq);
    const inlineValue = eq === -1 ? undefined : token.slice(eq + 1);
    const kind = spec[name];

    if (!kind) throw usageError(`Unknown option: ${token}`);
    if (kind === "boolean") {
      if (inlineValue !== undefined) {
        const lowered = inlineValue.toLowerCase();
        if (!["", "1", "true", "yes"].includes(lowered)) {
          throw usageError(`Option --${name} takes no value`);
        }
      }
      flags[name] = true;
      continue;
    }

    let value = inlineValue;
    if (value === undefined) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        throw usageError(`Option --${name} requires a value`);
      }
      value = next;
      i += 1;
    }
    if (value === "") throw usageError(`Option --${name} requires a value`);
    flags[name] = value;
  }

  return { flags, positionals };
}

function parseDepth(value) {
  if (value === undefined) return undefined;
  if (value !== "basic" && value !== "advanced") {
    throw usageError(`--depth must be "basic" or "advanced", got "${value}"`);
  }
  return value;
}

function parseInteger(name, value, min, max) {
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) {
    throw usageError(`--${name} must be an integer, got "${value}"`);
  }
  const n = Number(value);
  if (n < min || n > max) {
    throw usageError(`--${name} must be between ${min} and ${max}, got ${n}`);
  }
  return n;
}

function requireUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("bad protocol");
    return value;
  } catch {
    throw usageError(`Invalid URL: ${value}`);
  }
}

function buildRequest(argv) {
  const [command, ...rest] = argv;
  if (command === undefined) throw usageError("Missing command");
  if (command === "--help" || command === "-h") return { help: true };

  if (command === "search") {
    const { flags, positionals } = parseArgs(rest, {
      "max-results": "value",
      depth: "value",
      answer: "boolean",
    });
    if (flags.help) return { help: true };
    if (positionals.length === 0) throw usageError("search requires a query");
    const query = positionals.join(" ").trim();
    if (!query) throw usageError("search requires a non-empty query");

    const body = { query };
    const maxResults = parseInteger("max-results", flags["max-results"], 1, 20);
    const depth = parseDepth(flags.depth);
    if (maxResults !== undefined) body.max_results = maxResults;
    if (depth !== undefined) body.search_depth = depth;
    if (flags.answer) body.include_answer = true;

    return { path: "/search", body };
  }

  if (command === "extract") {
    const { flags, positionals } = parseArgs(rest, { depth: "value" });
    if (flags.help) return { help: true };
    if (positionals.length === 0) throw usageError("extract requires at least one URL");

    const body = { urls: positionals.map(requireUrl) };
    const depth = parseDepth(flags.depth);
    if (depth !== undefined) body.extract_depth = depth;

    return { path: "/extract", body };
  }

  if (command === "crawl") {
    const { flags, positionals } = parseArgs(rest, { limit: "value" });
    if (flags.help) return { help: true };
    if (positionals.length !== 1) throw usageError("crawl requires exactly one URL");

    const body = { url: requireUrl(positionals[0]) };
    const limit = parseInteger("limit", flags.limit, 1, 100);
    if (limit !== undefined) body.limit = limit;

    return { path: "/crawl", body };
  }

  throw usageError(`Unknown command: ${command}`);
}

function truncate(text, max = 2000) {
  return text.length <= max ? text : `${text.slice(0, max)}… (${text.length} chars)`;
}

/** Pull a human-readable message out of an upstream error body. */
function upstreamMessage(bodyText) {
  const trimmed = bodyText.trim();
  if (!trimmed) return "";
  try {
    const parsed = JSON.parse(trimmed);
    const candidates = [
      parsed?.detail?.error,
      parsed?.error?.message,
      parsed?.detail,
      parsed?.error,
      parsed?.message,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
    }
  } catch {
    // Not JSON: fall through to the raw text.
  }
  return truncate(trimmed.replace(/\s+/g, " "), 300);
}

function fail(payload, exitCode) {
  process.stderr.write(`${JSON.stringify({ error: payload })}\n`);
  process.exitCode = exitCode;
}

async function request(baseUrl, { path, body }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  let response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    if (error?.name === "AbortError") {
      throw new Error(`Request to ${path} timed out after ${TIMEOUT_MS}ms`);
    }
    const cause = error?.cause?.message || error?.message || String(error);
    throw new Error(`Network error for ${path}: ${cause}`);
  }

  let text;
  try {
    text = await response.text();
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error(`Request to ${path} timed out after ${TIMEOUT_MS}ms`);
    }
    throw new Error(`Failed to read response body for ${path}: ${error?.message || error}`);
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const detail = upstreamMessage(text);
    const error = new Error(
      `HTTP ${response.status} from ${path}${detail ? `: ${detail}` : ""}`,
    );
    error.status = response.status;
    error.body = truncate(text);
    throw error;
  }

  try {
    return JSON.parse(text);
  } catch {
    const error = new Error(`Upstream returned non-JSON for ${path}`);
    error.status = response.status;
    error.body = truncate(text);
    throw error;
  }
}

async function main() {
  const requestSpec = buildRequest(process.argv.slice(2));

  if (requestSpec.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }

  const baseUrl = resolveBaseUrl();

  try {
    const result = await request(baseUrl, requestSpec);
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } catch (error) {
    if (error?.usage) throw error;
    const payload = { message: error.message };
    if (error.status !== undefined) payload.status = error.status;
    if (error.body !== undefined) payload.body = error.body;
    fail(payload, 1);
  }
}

try {
  await main();
} catch (error) {
  if (error?.usage) {
    process.stderr.write(`Error: ${error.message}\n\n${USAGE}\n`);
    process.exitCode = 2;
  } else {
    fail({ message: error?.message || String(error) }, 1);
  }
}
