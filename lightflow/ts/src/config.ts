/** Static configuration and the daemon runtime file. Mirrors `src/config.rs`. */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { AppError } from './errors.ts';

export const DEFAULT_PORT = 8787;
export const HOST = '127.0.0.1';
export const DEFAULT_DATA_DIR_NAME = '.lightflow';

export interface Config {
  dataDir: string;
  port: number;
}

export function resolveConfig(dataDir?: string, port?: number): Config {
  let resolvedDataDir: string;
  if (dataDir !== undefined) {
    if (dataDir === '') throw new AppError('internal_error', 'configuration error: data dir must not be empty');
    resolvedDataDir = resolve(dataDir);
  } else if (process.env.LIGHTFLOW_HOME !== undefined) {
    if (process.env.LIGHTFLOW_HOME === '') {
      throw new AppError('internal_error', 'configuration error: LIGHTFLOW_HOME must not be empty');
    }
    resolvedDataDir = resolve(process.env.LIGHTFLOW_HOME);
  } else {
    resolvedDataDir = join(homedir(), DEFAULT_DATA_DIR_NAME);
  }

  let resolvedPort: number;
  if (port !== undefined) {
    resolvedPort = port;
  } else if (process.env.LIGHTFLOW_PORT !== undefined) {
    const raw = process.env.LIGHTFLOW_PORT;
    if (!/^\d+$/.test(raw)) {
      throw new AppError(
        'internal_error',
        `configuration error: LIGHTFLOW_PORT must be an integer between 0 and 65535, got ${JSON.stringify(raw)}`,
      );
    }
    resolvedPort = Number(raw);
    if (resolvedPort > 65_535) {
      throw new AppError(
        'internal_error',
        `configuration error: LIGHTFLOW_PORT must be an integer between 0 and 65535, got ${JSON.stringify(raw)}`,
      );
    }
  } else {
    resolvedPort = DEFAULT_PORT;
  }

  return { dataDir: resolvedDataDir, port: resolvedPort };
}

export function dbPath(config: Config): string {
  return join(config.dataDir, 'lightflow.db');
}

export function runtimePath(config: Config): string {
  return join(config.dataDir, 'daemon.json');
}

export function lockPath(config: Config): string {
  return join(config.dataDir, 'daemon.lock');
}

export function logPath(config: Config): string {
  return join(config.dataDir, 'daemon.log');
}

export function createDataDir(config: Config): void {
  mkdirSync(config.dataDir, { recursive: true });
}

export interface RuntimeFile {
  pid: number;
  host: string;
  port: number;
  version: string;
  started_at: string;
  data_dir: string;
}

export function makeRuntimeFile(config: Config, port: number, version: string): RuntimeFile {
  return {
    pid: process.pid,
    host: HOST,
    port,
    version,
    started_at: new Date().toISOString(),
    data_dir: config.dataDir,
  };
}

export function runtimeBaseUrl(runtime: RuntimeFile): string {
  return `http://${runtime.host}:${runtime.port}`;
}

export function readRuntime(path: string): RuntimeFile | null {
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as RuntimeFile;
    return parsed;
  } catch (error) {
    throw new AppError(
      'internal_error',
      `configuration error: invalid runtime file ${path}: ${(error as Error).message}`,
    );
  }
}

export function writeRuntimeAtomic(runtime: RuntimeFile, path: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(runtime));
  renameSync(tmp, path);
}

export function removeRuntimeIfPid(path: string, pid: number): boolean {
  const runtime = readRuntime(path);
  if (runtime?.pid !== pid) return false;
  try {
    rmSync(path);
    return true;
  } catch {
    return false;
  }
}

/** Stable id for a config, used by cache keys. */
export function configKey(config: Config): string {
  return createHash('sha256').update(`${config.dataDir}\0${config.port}`).digest('hex');
}
