/**
 * SQLite connection, schema, and single-daemon lock.
 *
 * The schema is byte-for-byte the Rust schema so an existing `~/.lightflow`
 * database keeps working. Fresh databases apply 0001 plus the later column
 * additions; an existing Rust database only needs the `content` and
 * `description` column checks.
 */

import { Database } from 'bun:sqlite';
import { dlopen, FFIType } from 'bun:ffi';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';

import { AppError } from './errors.ts';

export type Db = Database;

const SCHEMA_0001 = `
CREATE TABLE workflows (
  name TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE workflow_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workflow_name TEXT NOT NULL REFERENCES workflows(name),
  version INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  yaml TEXT NOT NULL,
  definition_json TEXT NOT NULL,
  node_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(workflow_name, version)
);
CREATE INDEX workflow_versions_lookup
  ON workflow_versions(workflow_name, content_hash);

CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  workflow_name TEXT NOT NULL,
  workflow_version_id INTEGER NOT NULL REFERENCES workflow_versions(id),
  workflow_version INTEGER NOT NULL,
  input_json TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE INDEX runs_workflow_created ON runs(workflow_name, created_at DESC);
CREATE INDEX runs_status ON runs(status);

CREATE TABLE run_nodes (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  node_id TEXT NOT NULL,
  task_id TEXT NOT NULL UNIQUE,
  node_type TEXT NOT NULL,
  title TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  needs_json TEXT NOT NULL,
  join_mode TEXT NOT NULL,
  on_failure TEXT NOT NULL,
  output_fields_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL,
  decision TEXT,
  summary TEXT,
  output_json TEXT,
  actor TEXT,
  error TEXT,
  not_before INTEGER,
  created_at INTEGER NOT NULL,
  ready_at INTEGER,
  completed_at INTEGER,
  PRIMARY KEY(run_id, node_id)
);
CREATE INDEX run_nodes_waiting
  ON run_nodes(status, node_type, ready_at);

CREATE TABLE run_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  node_id TEXT,
  task_id TEXT,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX run_events_run ON run_events(run_id, id);
`;

export const MAX_CONNECTIONS = 8;
export const BUSY_TIMEOUT_MS = 5_000;

function tableExists(db: Database, name: string): boolean {
  const row = db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) as
    | { name: string }
    | null;
  return row !== null;
}

function columnExists(db: Database, table: string, column: string): boolean {
  const rows = db.query(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return rows.some((row) => row.name === column);
}

function migrate(db: Database): void {
  if (!tableExists(db, 'workflows')) {
    db.exec(SCHEMA_0001);
  }
  if (!columnExists(db, 'run_nodes', 'content')) {
    db.exec('ALTER TABLE run_nodes ADD COLUMN content TEXT;');
  }
  if (!columnExists(db, 'runs', 'description')) {
    db.exec('ALTER TABLE runs ADD COLUMN description TEXT;');
  }
}

export function open(path: string): Database {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = FULL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
  return db;
}

export function openMigrated(path: string): Database {
  const db = open(path);
  try {
    migrate(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* Advisory daemon lock                                                       */
/* -------------------------------------------------------------------------- */

const LOCK_EX = 2;
const LOCK_NB = 4;
const LOCK_UN = 8;

interface LockFfi {
  symbols: { flock: (fd: number, operation: number) => number };
}

let lockFfi: LockFfi | null = null;

function getLockFfi(): LockFfi {
  if (lockFfi !== null) return lockFfi;
  const library = process.platform === 'darwin' ? 'libSystem.B.dylib' : 'libc.so.6';
  lockFfi = dlopen(library, {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  }) as unknown as LockFfi;
  return lockFfi;
}

/** An exclusive advisory lock held for the daemon's lifetime. */
export class DaemonLock {
  private readonly fd: number;
  private released = false;

  private constructor(fd: number) {
    this.fd = fd;
  }

  static acquire(path: string): DaemonLock {
    mkdirSync(dirname(path), { recursive: true });
    const fd = openSync(path, 'a+');
    const result = getLockFfi().symbols.flock(fd, LOCK_EX | LOCK_NB);
    if (result !== 0) {
      closeSync(fd);
      throw new AppError('daemon_locked', `daemon already running for data dir: ${path}`);
    }
    return new DaemonLock(fd);
  }

  release(): void {
    if (this.released) return;
    this.released = true;
    try {
      getLockFfi().symbols.flock(this.fd, LOCK_UN);
    } finally {
      closeSync(this.fd);
    }
  }
}
