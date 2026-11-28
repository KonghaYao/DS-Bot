# Lightflow 实现契约

> 状态：实现中的单一事实源。代码与本文冲突时，以本文为准；发现本文内部矛盾时停止并报告，不要自行扩大范围。
>
> 工作目录：`/Users/mino/code/peri/deploy/lightflow`（独立 Cargo 工程，自带空 `[workspace]`）。
> 禁止修改该目录之外的仓库文件；禁止 git commit / push / amend。

## 0. 目标

实现一个本地、单进程、SQLite 持久化的 YAML DAG workflow daemon，最终产物是一个 `lightflow` binary。

核心能力：

- workflow define / list / detail / version
- run start / list / detail / cancel
- Agent 待办 list / detail / complete
- delay、noop、join、agent 四类节点
- 不可变 workflow 版本；run 启动时钉住版本
- 单 HTML 只读 UI（CDN 渲染 DAG）
- Rust lib：typed HTTP client + daemon 生命周期管理
- CLI：Agent 可脚本化地完成全部 workflow 操作
- 无推送、无 SSE/WebSocket、无 Agent 运行时、无 shell 执行器

## 1. 非目标

- 不内置 shell / HTTP / 脚本执行器
- 不调用模型、不实现 Agent
- 不做 cron / webhook / 文件监听
- 不做 role / assignee / 鉴权 / 远程监听
- 不做 condition / subworkflow 节点
- 不做节点 retry、workflow/run 删除
- 不做多 daemon、多机、多租户

## 2. 工程约束

- Rust edition 2021；package 名为 `lightflow`。
- `Cargo.toml` 增加空 `[workspace]`，避免被父仓库 workspace 捕获。
- lib 边界使用 `thiserror` 的结构化错误和 crate 级 `Result`；bin/CLI 用 `anyhow::Result` 组织调用链。
- 运行期诊断使用 `tracing`，禁止新增 `println!`、`eprintln!`、`dbg!`。CLI 的用户数据输出使用 `writeln!`/`write_all`，错误和提示写 stderr。
- 不在请求路径使用 `unwrap` / `expect`；测试代码可以。
- 不跨 `.await` 持有 std 锁 guard；共享写状态用 `tokio::sync::Mutex`。
- 必须通过：
  - `cargo fmt --all -- --check`
  - `cargo clippy --all-targets --all-features -- -D warnings`
  - `cargo test`
  - `cargo build --release`
- 单元测试 ≥30 行时放在同目录 `*_test.rs`，用 `#[cfg(test)] #[path = "xxx_test.rs"] mod tests;` 挂载；小测试可放文件末尾 `#[cfg(test)] mod tests`。集成测试放 `tests/`。
- 初版测试只要求覆盖关键纯逻辑和一条端到端 happy path（约 10%）；复杂场景暴露的缺陷在修复阶段补回归测试。
- 失败要保留原因链和结构化字段；不要用通用文案吞掉诊断。

### 建议依赖

```toml
[package]
name = "lightflow"
version = "0.1.0"
edition = "2021"
rust-version = "1.95"

[workspace]

[dependencies]
anyhow = "1"
axum = "0.8.9"
chrono = { version = "0.4", features = ["serde"] }
clap = { version = "4.6", features = ["derive", "env"] }
dirs = "7"
hex = "0.4"
libc = "0.2"
reqwest = { version = "0.13.4", default-features = false, features = ["json", "rustls"] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
serde_norway = "0.9.42"
sha2 = "0.10"
sqlx = { version = "0.9", default-features = false, features = ["runtime-tokio", "sqlite", "migrate", "macros"] }
thiserror = "2"
tokio = { version = "1.53", features = ["full"] }
tokio-util = "0.7"
tower-http = { version = "0.6", features = ["trace"] }
tracing = "0.1"
tracing-subscriber = { version = "0.3", features = ["env-filter", "fmt"] }
url = "2"
uuid = { version = "1", features = ["v7", "serde"] }

[dev-dependencies]
tempfile = "3"
```

Axum 0.8 路径参数使用 `/{name}` 语法，不是 `/:name`。

## 3. 目录建议

```text
Cargo.toml
migrations/0001_init.sql
src/
  lib.rs
  main.rs
  config.rs
  error.rs
  db.rs
  daemon.rs
  client.rs
  cli.rs
  ui.rs
  model/
    mod.rs
    definition.rs
    field.rs
    run.rs
    task.rs
  engine/
    mod.rs
    advance.rs
    scheduler.rs
  http/
    mod.rs
    api.rs
    dto.rs
    error.rs
ui/index.html
examples/review.yaml
examples/agent-loop.sh
README.md
```

阶段一可以不创建 `http/`、`cli.rs`、`ui.rs`、`client.rs`、`daemon.rs`；阶段二/三补。

## 4. 配置与 daemon 生命周期

默认：

- data dir：`~/.lightflow`，可通过 `LIGHTFLOW_HOME` 或 `--data-dir` 覆盖
- host：固定 `127.0.0.1`，不提供远程 bind
- port：`8787`，可通过 `LIGHTFLOW_PORT` 或 `--port` 覆盖；允许 `0` 便于测试
- db：`<data_dir>/lightflow.db`
- runtime：`<data_dir>/daemon.json`
- lock：`<data_dir>/daemon.lock`
- log：由 lib/CLI 启动时重定向到 `<data_dir>/daemon.log`

`daemon.json`：

```json
{"pid":123,"host":"127.0.0.1","port":8787,"version":"0.1.0","started_at":"2026-11-28T00:00:00Z","data_dir":"/Users/x/.lightflow"}
```

约束：

- 同一 data dir 只允许一个 daemon：打开 `daemon.lock`，`flock(LOCK_EX|LOCK_NB)` 持有到进程退出；失败时返回明确错误。
- bind 成功后原子写 `daemon.json`（tmp + rename）。
- 优雅退出时删除 `daemon.json`（仅当 pid 匹配），关闭 scheduler 和 DB pool。
- `POST /api/shutdown` 触发优雅退出；先返回响应，再延迟取消。
- `lightflow serve` 前台运行，日志走 stderr；lib 启动子进程时 stdout/stderr 追加到 `daemon.log`。
- lib 启动独立子进程：stdin null、stdout/stderr 文件、Unix 上独立 process group；等待 runtime 文件 + `/api/health`，最多 10 秒；子进程退出时返回日志尾部。
- binary 发现顺序：显式参数 → `LIGHTFLOW_BIN` → 当前可执行文件同目录的 `lightflow` → PATH 中的 `lightflow`。
- `status` 读 runtime + health；`stop` 调 shutdown，超时后可用 SIGTERM 兜底。

## 5. YAML 定义

### 5.1 示例

```yaml
name: review-pr
description: Review a pull request before merge

policy:
  join: all
  on_failure: fail_run

input:
  fields:
    repo:
      type: string
      required: true
      description: "owner/name"
    pr:
      type: integer
      required: true

nodes:
  - id: start
    type: noop
    title: Start

  - id: review-api
    type: agent
    title: Review API changes
    instructions: |
      Inspect the API diff, then approve or reject.
    needs: [start]
    output:
      fields:
        risk:
          type: string
          required: true
          enum: [low, medium, high]
        findings:
          type: array
          required: false

  - id: review-ui
    type: agent
    title: Review UI changes
    instructions: |
      Inspect the UI diff, then approve or reject.
    needs: [start]
    output:
      fields:
        risk:
          type: string
          required: true
          enum: [low, medium, high]

  - id: merge
    type: join
    title: Both reviews approved
    needs: [review-api, review-ui]

  - id: cooldown
    type: delay
    title: Wait before release
    duration: 10m
    needs: [merge]
```

### 5.2 结构

- 顶层：`name`、`description?`、`policy?`、`input?`、`nodes`。
- `policy.join`：`all | any`，默认 `all`。
- `policy.on_failure`：`fail_run | continue`，默认 `fail_run`。
- 节点：`id`、`type`、`title`、`needs?`、`join?`、`on_failure?`、`instructions?`、`output?`、`duration?`。
- `type`：`agent | noop | join | delay`。
- `needs` 默认空；必须是已存在节点，不能自依赖，不能重复。
- `join` 节点要求 `needs.len() >= 2`。
- 节点级 `join` 覆盖 workflow policy；节点级 `on_failure` 只允许 agent 节点。
- 不允许 `version` 字段；版本由服务端分配。
- 所有结构体 `deny_unknown_fields`。

### 5.3 字段声明

- 类型：`string | number | integer | boolean | object | array`。
- `required` 默认 `true`。
- `enum` 可选；只允许标量类型与数组元素，值必须与声明类型匹配，且不重复。
- `description` 可选。
- `object` / `array` 内部不做嵌套校验；整体必须是合法 JSON 对象/数组。
- 未知字段拒绝；`null` 视为类型不匹配；可选字段只能“缺失”，不能显式 null。
- input 和 agent output 共用同一校验实现。
- 字段名：`[A-Za-z_][A-Za-z0-9_-]*`，长度 1..64。
- 每个 output/input 最多 100 个字段。

### 5.4 校验与限制

- `name`：`[a-z0-9][a-z0-9_-]{0,63}`。
- node id：`[A-Za-z0-9][A-Za-z0-9_-]{0,63}`，全局唯一。
- 1..1000 个 node。
- title 非空，≤200 字符；description ≤2000；instructions ≤200_000；summary ≤4000；actor ≤128。
- agent 节点必须有非空 `instructions`，不能有 `duration`。
- noop/join 不能有 `instructions`/`output`/`duration`/`on_failure`。
- delay 必须有 `duration`，不能有 `instructions`/`output`/`on_failure`。
- duration：单个整数 + 单位 `ms|s|m|h|d`，例如 `500ms`、`30m`、`2h`；必须 >0；转成毫秒后不得溢出。
- 必须检测环（Kahn 或 DFS），并给出具体节点路径。
- 返回结构化校验错误：`{path, message}` 列表；YAML 解析错误保留行列位置。

### 5.5 规范化哈希

- 用解析后的定义生成固定顺序的 canonical JSON：
  - `policy`、`input.fields`、node 字段固定顺序；
  - `nodes` 按 `id` 排序；
  - `BTreeMap` 保证字段顺序；
  - 不包含注释和 YAML 空白。
- SHA-256 小写 hex。
- 仅当与当前 latest 版本哈希相同才幂等返回；与历史旧版本相同但与 latest 不同，必须创建新版本。

## 6. DAG 语义

### 6.1 状态

- run：`running | succeeded | failed | cancelled`
- node：`pending | waiting | succeeded | failed | skipped | cancelled`

### 6.2 推进

- 根节点（无 needs）在 run 启动后 ready。
- `join: all`：所有 needs 都 succeeded 才 ready；任一 need 为 failed/skipped/cancelled，则本节点 skipped。
- `join: any`：任一 need succeeded 即 ready；所有 needs 终止且没有任何成功，则 skipped。
- 无 needs 的节点不受 join 策略阻塞。
- ready 后：
  - `noop` / `join`：立即 succeeded。
  - `delay`：进入 waiting，记录 `ready_at` 和 `not_before = now + duration`；到点 succeeded。
  - `agent`：进入 waiting；task 可见。
- 一个 tick 内循环应用，直到没有新 transition；这样 noop 链能在一次 tick 内推进完。
- 若没有 ready、没有 waiting、仍有 pending：作为一致性兜底，将这些 pending 置为 skipped（reason `unreachable`），并记录事件。

### 6.3 失败与取消

- agent `reject` = 节点 failed，`error = summary`。
- 有效 `on_failure`：节点覆盖值，否则 workflow policy。
- `fail_run`：首个失败立即将 run 置 failed；所有 pending/waiting 节点置 cancelled；记录 `run_failed` 和节点事件。
- `continue`：失败节点保持 failed；独立分支继续；AND-join 下游 skipped；所有节点终止后 run 仍为 failed（只要存在 failed 节点）。
- run cancel：running 时允许；所有 pending/waiting 置 cancelled；run cancelled；晚到的 complete 返回 409。
- run 终态判定：所有节点 terminal 后，有 failed → failed；否则有 cancelled → cancelled；否则 succeeded。

### 6.4 时间

- DB 存 UTC 毫秒整数。
- API 输出 RFC3339 UTC 字符串。
- scheduler tick 间隔 250ms；API 写入后 `Notify` 唤醒。
- 启动时立即 tick，恢复 waiting delay 和 pending 状态；过期的 delay 直接触发。

## 7. 持久化

SQLite：WAL、`synchronous=FULL`、`foreign_keys=ON`、`busy_timeout=5s`。迁移放 `migrations/`，用 `sqlx::migrate!`。

```sql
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
```

- run_id、task_id 使用 UUIDv7。
- 每个 node 在 run 创建时分配 task_id（即使不是 agent）。
- run_nodes 快照 `instructions` 和 `output_fields_json`，便于 task 查询；定义版本仍是权威。
- 所有写状态操作走 `Engine` 的全局 `tokio::sync::Mutex<()>`，串行化；读走 pool。
- 事件 kind 建议：`run_started`、`run_succeeded`、`run_failed`、`run_cancelled`、`node_waiting`、`node_succeeded`、`node_failed`、`node_skipped`、`node_cancelled`、`agent_completed`。
- 每个事务内同时更新状态、写事件；崩溃不能留下半状态。

## 8. HTTP API

统一 JSON、snake_case；错误：

```json
{"error":{"code":"validation_error","message":"...","details":[{"path":"nodes[1].needs[0]","message":"unknown node"}]}}
```

状态码：400 校验/解析；404 不存在；409 状态冲突；500 内部错误。

| Method | Path | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 健康与 runtime 信息 |
| GET | `/api/workflows` | 列表，`limit`/`offset` |
| POST | `/api/workflows` | raw YAML body；201 新版本，200 幂等 |
| GET | `/api/workflows/{name}` | 最新版本 + 版本历史 + definition + yaml |
| GET | `/api/workflows/{name}/versions/{version}` | 指定版本 |
| POST | `/api/workflows/{name}/runs` | body `{version?, input?}`；201 |
| GET | `/api/runs` | 列表，`workflow`/`status`/`limit`/`offset` |
| GET | `/api/runs/{id}` | 详情：definition、yaml、nodes、events、input |
| POST | `/api/runs/{id}/cancel` | 仅 running |
| GET | `/api/tasks` | waiting agent 摘要，`workflow`/`run_id`/`limit`/`offset` |
| GET | `/api/tasks/{task_id}` | 详情；终态也可读 |
| POST | `/api/tasks/{task_id}/complete` | 固定信封 |
| POST | `/api/shutdown` | 优雅停止 |
| GET | `/` | 嵌入 HTML |

### 8.1 DTO 关键字段

健康：

```json
{"status":"ok","version":"0.1.0","pid":123,"host":"127.0.0.1","port":8787,"started_at":"...","data_dir":"..."}
```

define 结果：

```json
{"name":"review-pr","version":1,"hash":"...","node_count":5,"created":true}
```

workflow 列表项：

```json
{"name":"review-pr","description":"...","latest_version":1,"node_count":5,"created_at":"...","updated_at":"...","run_counts":{"running":0,"succeeded":1,"failed":0,"cancelled":0},"last_run":{"id":"...","status":"succeeded","created_at":"..."}}
```

workflow 详情：

```json
{"name":"...","description":"...","latest_version":1,"versions":[{"version":1,"hash":"...","node_count":5,"created_at":"..."}],"yaml":"...","definition":{...}}
```

run 列表项：

```json
{"id":"...","workflow":"...","workflow_version":1,"status":"running","created_at":"...","ended_at":null,"error":null,"progress":{"total":5,"pending":1,"waiting":2,"succeeded":2,"failed":0,"skipped":0,"cancelled":0}}
```

run 详情：run 列表字段 + `input` + `definition` + `yaml` + `nodes[]` + `events[]`。

run node：

```json
{"node_id":"review-api","task_id":"...","type":"agent","title":"...","status":"waiting","needs":["start"],"join":"all","on_failure":"fail_run","instructions":"...","output_fields":{...},"decision":null,"summary":null,"output":null,"actor":null,"error":null,"waiting_since":"...","not_before":null,"completed_at":null}
```

task 摘要：

```json
{"task_id":"...","run_id":"...","workflow":"...","workflow_version":1,"node_id":"...","title":"...","waiting_since":"...","instructions_preview":"..."}
```

task 详情：

```json
{"task_id":"...","run_id":"...","workflow":"...","workflow_version":1,"node_id":"...","node_type":"agent","title":"...","status":"waiting","instructions":"...","waiting_since":"...","run":{"status":"running","input":{},"created_at":"..."},"upstream":{"start":{"node_id":"start","type":"noop","status":"succeeded","decision":null,"summary":null,"output":null}},"reply_spec":{"decision":{"allowed":["approve","reject"]},"summary":{"required":true,"max_length":4000},"output":{"fields":{...}},"actor":{"required":false,"max_length":128}},"completion":null}
```

- `upstream` 是所有传递祖先，map key 为 node_id。
- 终态 task 的 `completion` 包含 decision/summary/output/actor/completed_at；waiting 时为 null。
- 列表只返回 running run 中 waiting agent；按 `ready_at` 升序。

### 8.2 Agent 写回

```json
{"decision":"approve","summary":"LGTM","output":{"risk":"low"},"actor":"review-agent"}
```

- decision：`approve|reject`，必填。
- summary：trim 后非空，≤4000。
- output：按节点 output_fields 严格校验；缺省视为 `{}`。
- actor 可选，≤128。
- first-write-wins；无 claim。
- 相同 payload 重试（忽略 actor）返回 200 `idempotent:true`；不同 payload 或非 waiting 返回 409。
- approve → succeeded；reject → failed，error=summary，按 on_failure 推进。
- 响应：`{task_id,run_id,node_id,node_status,run_status,idempotent}`。

## 9. CLI

```bash
lightflow serve [--data-dir PATH] [--port PORT]
lightflow status
lightflow stop

lightflow workflow list
lightflow workflow show <name> [--version N] [--yaml]
lightflow workflow versions <name>
lightflow workflow define <file|->
lightflow workflow run <name> [--version N] [--input <file|->]

lightflow run list [--workflow NAME] [--status STATUS]
lightflow run show <run-id>
lightflow run cancel <run-id>
lightflow run watch <run-id> [--interval-ms MS] [--skip-initial-waiting]

lightflow task list [--workflow NAME] [--run RUN_ID]
lightflow task show <task-id>
lightflow task complete <task-id> --decision approve|reject --summary TEXT [--output <file|->] [--actor NAME]
lightflow task complete <task-id> --reply <file|->
```

- workflow/run/task 命令自动 `ensure_daemon`；`--no-start` 禁止自动启动；`serve/status/stop` 不自动启动。
- `run watch` 只读：轮询 `GET /api/runs/{id}`，以 compact NDJSON 逐行输出状态变化，终态后退出 0；不新增 API，不改变运行状态。`--interval-ms` 默认 1000，最小 100。`--skip-initial-waiting` 只抑制首轮快照中已经处于 waiting 的 agent 任务所对应的 `task_waiting` 行（用于重连去重）；不影响 `snapshot`、`node`、`run` 行，也不影响轮询节奏与退出码；默认（不带开关）仍上报首轮 waiting 任务，watch 启动后新进入 waiting 的任务始终上报。
- 全局 `--json` 强制 JSON；非 TTY 默认 JSON；TTY 默认表格。`--json` 和表格都写 stdout；错误/提示写 stderr。
- JSON 模式错误也输出结构化 JSON 到 stderr，并以非零退出。
- `task complete --reply` 与 flags 互斥。
- `workflow show --yaml` 只输出 YAML。
- 退出码：成功 0；运行错误 1；clap 用法错误 2。

## 10. Rust lib

```rust
pub struct LightflowClient { /* base_url, reqwest::Client */ }

pub struct DaemonOptions {
    pub data_dir: Option<PathBuf>,
    pub port: Option<u16>,
    pub binary: Option<PathBuf>,
    pub start_timeout: Option<Duration>,
}

impl LightflowClient {
    pub fn connect(base_url: impl Into<String>) -> Result<Self, ClientError>;
    pub async fn ensure_daemon(options: DaemonOptions) -> Result<Self, ClientError>;
    pub async fn daemon_status(&self) -> Result<Health, ClientError>;
    pub async fn shutdown_daemon(&self) -> Result<(), ClientError>;
    pub async fn list_workflows(&self) -> Result<Vec<WorkflowSummary>, ClientError>;
    pub async fn define_workflow(&self, yaml: &str) -> Result<DefineResult, ClientError>;
    pub async fn get_workflow(&self, name: &str) -> Result<WorkflowDetail, ClientError>;
    pub async fn get_workflow_version(&self, name: &str, version: u32) -> Result<WorkflowVersionDetail, ClientError>;
    pub async fn start_run(&self, name: &str, req: StartRunRequest) -> Result<RunSummary, ClientError>;
    pub async fn list_runs(&self, filter: RunFilter) -> Result<Vec<RunSummary>, ClientError>;
    pub async fn get_run(&self, id: &str) -> Result<RunDetail, ClientError>;
    pub async fn cancel_run(&self, id: &str) -> Result<RunSummary, ClientError>;
    pub async fn list_tasks(&self, filter: TaskFilter) -> Result<Vec<TaskSummary>, ClientError>;
    pub async fn get_task(&self, id: &str) -> Result<TaskDetail, ClientError>;
    pub async fn complete_task(&self, id: &str, req: CompleteTaskRequest) -> Result<CompleteTaskResult, ClientError>;
}
```

- 客户端错误用 thiserror，保留 HTTP status 和服务端 message/code。
- `ensure_daemon`：健康则复用；否则 spawn、等待 health；超时读取 log 尾部。
- CLI 使用同一 client，不重复实现 HTTP。

## 11. Web UI

- `ui/index.html` 单文件，`include_str!` 嵌入，`GET /` 返回。
- 无构建步骤；Mermaid 用 CDN ESM：
  `https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs`
- 页面 hash 路由：
  - `#/workflows`
  - `#/workflows/{name}`
  - `#/runs`
  - `#/runs/{id}`
  - `#/tasks`
- 只读，不提供 define/start/complete/cancel 按钮。
- 列表 5s 轮询；run detail 2s；切换路由清理 timer；页面隐藏可暂停。
- run detail：DAG 图 + 节点卡片/详情面板 + 事件时间线 + run input + 版本。
- DAG 用 definition.nodes 的 needs 建图，按状态着色；Mermaid 失败时展示节点列表。
- task 页面：摘要列表 + 点击查看 instructions / reply_spec / upstream；不写回。
- 所有 JSON/YAML 用等宽 `<pre>`；空状态和错误 banner。
- 不引入前端框架；不用 `innerHTML` 直接插入未经转义的用户文本（除 Mermaid SVG）。

## 12. 关键实现细节

- `serde_norway` 解析 YAML；所有结构体 `deny_unknown_fields`。
- `NodeDefinition` 用单结构体 + `#[serde(rename = "type")] node_type`，避免复杂 enum flatten；验证按类型收紧。
- 版本哈希用 canonical JSON + SHA-256；`nodes` 排序。
- `define`：先解析/验证/哈希，再拿写锁；查 latest；同 hash 返回；否则插入 version+1。
- `start_run`：拿写锁；载入版本；校验 input；一个事务插入 run + 所有 run_nodes + `run_started` 事件；提交后 notify。
- `complete_task`：拿写锁；载入 task/run；状态检查；校验；事务更新 node + event + advance；提交后 notify。
- `advance`：纯函数 `next_transitions` + 持久化层；测试覆盖 join/failure/delay/cancel。
- 读接口不拿写锁；SQLite pool 最大 8 连接。
- API body limit 2 MiB；YAML 和 JSON 都适用。
- `run detail` 的 `definition` 来自钉住版本；`yaml` 原样返回。
- task detail 的 upstream 用 needs 图计算传递祖先，从 run_nodes 取状态/输出。
- 所有列表默认 `limit=50`，最大 500；workflow 按 `updated_at desc`，run 按 `created_at desc`，task 按 `ready_at asc`。
- 空 input：definition 无 input.fields 时，只接受 `{}`/缺省；有字段时严格校验。
- `output_fields_json` 在 run 创建时从定义快照；complete 只按快照校验，避免版本漂移。

## 13. 验收场景（复杂场景基线）

实现完成后必须在本机跑通以下场景（可用临时 data dir 和 `--port 0`）：

1. **happy path**：define 含 noop → 两个并行 agent → join(all) → delay(300ms) → agent 的 workflow；start run；task list 出现两个待办；逐个 show/complete；run 经过 delay 到 succeeded；输出、decision、事件、DAG 数据完整。
2. **版本钉住**：同内容重复 define 幂等；修改定义产生 v2；v1 的 run detail 仍返回 v1 YAML/definition；v2 run 使用 v2。
3. **input 校验**：缺必填、类型错、未知字段、显式 null 均 400；合法 input 正常启动。
4. **reject + fail_run**：reject 后 run 立即 failed；其他 pending/waiting 节点 cancelled；task list 清空；晚到 complete 409。
5. **on_failure=continue**：一个分支失败、另一个分支成功；成功分支仍可 complete；最终 run failed。
6. **join(any)**：两个分支，一个成功即推进 join(any)；另一个仍 waiting；完成后 run 终态符合失败/成功规则。
7. **幂等与并发**：相同 complete 重试 200 且 `idempotent:true`；不同 payload 或并发竞争只有一个成功，另一个 409。
8. **cancel**：waiting run 取消后 task 消失，run cancelled；晚到 complete 409。
9. **重启恢复**：agent waiting + delay waiting 的 run，停 daemon 再启动同一 data dir；任务仍在；delay 到点触发；complete 可继续。
10. **CLI**：`--json` 下 workflow list/define/run、run list/show、task list/show/complete 可用；`--reply -` 可用；错误结构化。
11. **lib**：`ensure_daemon`/`daemon_status`/`shutdown_daemon` 可用；重启后同 data dir 可复用。
12. **UI**：`GET /` 返回 HTML；页面可加载 `/api/*` 数据；DAG 数据完整；无写操作。

场景验证者应优先尝试破坏这些路径，并记录精确命令、输出、期望/实际、复现步骤。发现的每个缺陷在修复阶段补回归测试。

## 14. 阶段边界

- **阶段 1（core）**：Cargo、配置、DB、模型、YAML 校验、versioning、engine、scheduler、持久化、核心单元测试。不要实现 HTTP/CLI/UI。
- **阶段 2（API/daemon/lib）**：Axum API、scheduler 接线、serve、runtime/lock、lib client、daemon lifecycle、API 集成测试。不要完成完整 CLI/UI。
- **阶段 3（surface）**：CLI、嵌入式 UI、README、examples、完整 build/smoke。
- **阶段 4（repair）**：仅修复场景缺陷并补回归测试。
- **阶段 5（final verification）**：fresh verifier 重跑复杂场景、测试、fmt/clippy/build，给出 PASS/FAIL/PARTIAL。

所有阶段只允许写 `/Users/mino/code/peri/deploy/lightflow` 下的文件；禁止 commit/push/amend。
