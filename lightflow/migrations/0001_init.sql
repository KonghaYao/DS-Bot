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
