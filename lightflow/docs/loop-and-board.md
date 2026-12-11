# Lightflow 0.5.0：Loop 与 Agent Board 使用指南

这份文档给已经装过 Lightflow / DSH 插件的人升级到 **0.5.0**，并使用两个新能力：

- **Loop**：把重复的 stage 折叠成一个节点，固定次数重复。
- **Agent 节点 `mode: board | subagent`**：一个 lead agent 组织多个不同环境的 agent；board 模式使用 `herdr-compose` 0.2.4+ 的 Board，subagent 模式使用本机子代理。

全新安装（DSH + Lightflow + 插件 + herdr）请看 [INSTALL.md](../INSTALL.md)；本文只讲升级和新功能。

## 版本基线

| 组件 | 版本 |
| --- | --- |
| Lightflow | **0.5.0** |
| `@konghaoyao/dsh-lightflow` | **0.9.0** |
| herdr / `hc` | 能正常 `hc ls` / `hc send` 即可 |
| `herdr-compose`（仅 board 模式） | **0.2.4+** |
| Bun（仅从源码构建） | 1.4+ |

---

## 1. 升级到 0.5.0

### 1.1 升级 CLI

```bash
mise use -g github:KonghaYao/lightflow@0.5.0
lightflow --version        # lightflow 0.5.0
```

不用 mise 就从 [v0.5.0 Release](https://github.com/KonghaYao/lightflow/releases/tag/v0.5.0) 下载对应平台压缩包，解压后把 `lightflow` 放到 `PATH`。

### 1.2 升级插件

DSH 桌面版：

1. 打开 **Plugins**
2. 重新 Add 同一个 Git spec：

   ```text
   github:KonghaYao/DS-Bot#path:/lightflow/integrations/dsh-lightflow
   ```

3. 确认 `@konghaoyao/dsh-lightflow` 是 **0.9.0**，并且 bundle 和 `lightflow` 行都启用
4. **刷新页面**（右侧 Workflows 面板的 client 半需要重新加载）

CLI/Web profile：

```bash
dsh plugin --profile web add \
  'github:KonghaYao/DS-Bot#path:/lightflow/integrations/dsh-lightflow'
```

然后调用一次 `lightflow_workflow_list`。如果工具不可用，先看 [INSTALL.md 的排错一节](../INSTALL.md)。

### 1.3 确认 skill 已更新

`use-lightflow` 现在包含：

- Loop 写法
- Agent 节点的 `mode: board` / `mode: subagent`
- Board lead / worker 的完整流程

可以让 DSH 读一次 skill，或直接问：

> 打开 use-lightflow skill，告诉我 board 模式的 lead 流程。

---

## 2. Loop：固定次数重复

### 2.1 什么时候用

同一个 stage 需要重复 N 轮，例如：

- 评审 → 修改，连续 3 轮
- 生成 → 校验，连续 5 轮
- 每一轮都要等上一轮结果，再继续

之前要手写 `review-1`、`review-2`、`review-3`，现在折叠成一个 `loop`。

### 2.2 YAML

完整示例：[examples/loop-demo.yaml](../examples/loop-demo.yaml)

```yaml
name: loop-demo
description: Iterate a critique and revise stage three times.

input:
  fields:
    topic:
      type: string
      required: true

nodes:
  - id: start
    type: noop
    title: Start

  - id: improve
    type: loop
    title: Critique and revise
    needs: [start]
    iterations: 3
    body:
      - id: critique
        type: agent
        title: Critique the current note
        instructions: |
          Read the run input and upstream results. In iteration 1 find weak
          points; in later iterations review the previous revision.
          Submit the critique in content.

      - id: revise
        type: agent
        title: Revise the note
        needs: [critique]
        instructions: |
          Read this iteration's critique and the previous revision.
          Submit the revised note in content.

  - id: finish
    type: noop
    title: Done
    needs: [improve]
```

### 2.3 规则

- `iterations`：必填，1..100
- `body`：非空；body 里的节点只能依赖**同一个 body** 的节点
- body 根节点在 loop 的 `needs` 之后启动
- 每一轮 body 全部跑完，才进入下一轮
- 上一轮的 sink 节点会成为下一轮根节点的 upstream
- 嵌套 loop 不支持
- loop 节点本身不能带 `instructions` / `output` / `duration` / `join` / `on_failure`
- 单次 loop 展开上限 5000 个节点

### 2.4 运行时展开

YAML 是折叠的，运行时会展开成普通节点：

```text
improve#1.critique -> improve#1.revise
improve#2.critique -> improve#2.revise
improve#3.critique -> improve#3.revise
improve (内部 join，等最后一轮 sink)
finish
```

- `improve#2.critique` 的 upstream 里有 `improve#1.critique` / `improve#1.revise`
- 下游 `needs: [improve]` 不用改
- task 的 node id 会带 `#iteration`；`lightflow_task_show` 额外返回：

```json
"loop": { "node_id": "improve", "iteration": 2, "iterations": 3 }
```

### 2.5 跑起来

```bash
lightflow workflow define examples/loop-demo.yaml
lightflow workflow run loop-demo --input '{"topic":"loop demo"}'
lightflow task list --run <run-id>
```

或者在 DSH 里：

```text
lightflow_workflow_define(yaml=...)
lightflow_run_start(workflow="loop-demo", input={"topic":"loop demo"})
```

每一轮会按顺序出现 `improve#N.critique`、`improve#N.revise` 两个 task；完成方式与普通 agent task 完全一样，用 `lightflow_task_complete` 回填 `summary` / `content`。

### 2.6 面板

Workflows 面板把 loop 画成一张 **LOOP ×N** 的折叠卡，body 不展开；inspector 里有迭代次数。body 的 agent task 仍然逐轮出现在任务列表里。

---

## 3. Agent 节点：board / subagent

### 3.1 两种模式

`agent` 节点新增 `mode`：

```yaml
- id: team
  type: agent
  mode: board          # single | board | subagent
  title: Lead the team
  instructions: ...
```

| mode | 含义 | 谁来组织 worker |
| --- | --- | --- |
| `single`（默认） | 一个普通 worker | dispatcher 用 `hc send` 派一个 task |
| `board` | 这个 task 是 lead | lead 用 `herdr-compose board` 组织其他机器/终端上的 agent |
| `subagent` | 这个 task 是 lead | lead 用自己环境的 Task/Pi subagents 等本地子代理 |

`mode` 只允许出现在 `agent` 节点上；body 里的 agent 也可以用。

### 3.2 Board 是什么

`herdr-compose` 0.2.4 起内置 `herdr-compose board`，底层是 `herdr-board`：

- 跨机器、按 team / channel / Board 共享 task 和消息
- **pure pull**：Board 不会把消息推进终端；agent 必须自己运行 `next` / `inbox`
- 不能用 `hc send` / `hc keys` 传 Board 内容
- 有身份、权限、claim/lease、progress、finish、reply、ack、独立验收

它不是聊天窗口，而是“谁在做什么、做到哪、结果是什么”的共享状态板。

### 3.3 安装 Board CLI

```bash
mise use -g github:KonghaYao/herdr-compose@0.2.4
herdr-compose version
herdr-compose board version  # herdr-compose board 0.2.4
herdr-compose board -h       # 内嵌 herdr-board skill
```

只需要 Board 的机器可以解压 `herdr-board-0.2.4-<target>.tar.gz`，直接用 `herdr-board` 命令，不依赖 Compose。

### 3.4 Board 服务

Board 服务不在 Compose 里自动启动。本地测试可以用：

```bash
npx --yes @vercel/board@0.60.0 serve \
  --dir .board --port 4488 --no-open --no-inspect
```

默认 Board URL：

```text
http://127.0.0.1:4488/api/board
```

跨机器测试时，可以用 SSH 反向隧道把 Board 主机的 4488 暴露到远端：

```bash
# Board 主机
npx --yes @vercel/board@0.60.0 serve --dir .board --port 4488 --no-open --no-inspect
# 远端机器上执行
ssh -N -R 4488:127.0.0.1:4488 <remote-host>
```

两端都使用 `http://127.0.0.1:4488/api/board` 和同一个 Board token。生产环境请用所有 executor 都能直接访问的 Board。

### 3.5 每台机器的配置

每台机器各有一份 `herdr-board.yml` 和 `connections.yml`，token 不跨机器复制。

`herdr-board.yml`：

```yaml
version: 1
name: team-name
board:
  mode: external
  connection: team-board
  channel: team-channel
  allowed_owners: ["local:user:alice", "local:user:bob"]
  acceptors: ["local:user:alice"]
  lease_seconds: 300
  progress_seconds: 180
  hard_seconds: 3600
poll:
  interval: 1s
  default_wait: 0s
  max_wait: 30s
  page_limit: 100
agents:
  lead:
    profile: team-lead
    accepts: [implement]
  worker-a:
    profile: team-worker-a
    accepts: [implement, verify]
  worker-b:
    profile: team-worker-b
    accepts: [implement]
```

`connections.yml`（machine-local）：

```yaml
version: 1
connections:
  team-board:
    url: http://127.0.0.1:4488/api/board
    token_env: HERDR_BOARD_TOKEN
    timeout: 10s
```

```bash
export HERDR_BOARD_TOKEN='...'   # 每台机器自己的 token
```

token 也可以放 `token_file`（0600）；不要写进 manifest 或命令行参数。

### 3.6 先验证身份再写

在每台机器的真实工具环境里执行：

```bash
B="herdr-compose board -f /abs/herdr-board.yml --agent <agent> --connections /abs/connections.yml"
$B whoami --json
$B doctor --json
```

`whoami` 里重点看：

- `team` / `channel`
- `actor` / `principal`
- `profile`
- `permissions`
- `read_only`（空 `allowed_owners` 或未列出的 principal 是只读）
- `acceptors`

`doctor` 检查身份、权限、Board 可达性、状态目录、hc 可用性。

> 路径用绝对路径。`-f` 放在 `board` 后面才是 Board 的 manifest；Compose 自己的 `-f` 只用于服务 manifest。

### 3.7 Workflow：board lead

完整模板：[examples/agent-board-demo.yaml](../examples/agent-board-demo.yaml)

```yaml
name: agent-board-demo
input:
  fields:
    topic:            { type: string, required: true }
    board_manifest:   { type: string, required: true }
    board_connections:{ type: string, required: true }
    board_agent:      { type: string, required: true }
    board_acceptor:   { type: string, required: false }

nodes:
  - id: start
    type: noop
    title: Start

  - id: board-team
    type: agent
    mode: board
    title: Lead the Board team
    needs: [start]
    instructions: |
      You are the Board lead. Verify whoami/doctor, create one Board goal/entry,
      let workers poll next themselves, poll next/inbox, ack/reply/show, verify
      results, then complete this Lightflow task. Never push Board content with hc.

  - id: finish
    type: noop
    title: Done
    needs: [board-team]
```

启动：

```text
lightflow_run_start(
  workflow="agent-board-demo",
  input={
    "topic": "跨机器实现并验证一个 API",
    "board_manifest": "/abs/herdr-board.yml",
    "board_connections": "/abs/connections.yml",
    "board_agent": "lead"
  }
)
```

task 详情会包含 `mode: "board"`，dispatcher 应该把 [agent-board-prompt.md](../integrations/dsh-lightflow/skill/use-lightflow/references/agent-board-prompt.md) 作为 lead prompt，而不是普通 worker prompt。

### 3.8 Lead 流程

```bash
B="herdr-compose board -f /abs/herdr-board.yml --agent lead --connections /abs/connections.yml"

# 1. 身份/权限
$B whoami --json
$B doctor --json

# 2. 创建 goal / task
ACTOR="$($B whoami --json | jq -r .actor)"
# 没有 jq 时：
# ACTOR="$($B whoami --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["actor"])')"
$B run --kind implement --op "lightflow-<run-id>-<node-id>" \
  --acceptor "$ACTOR" \
  --goal "<完整任务描述>" \
  --independent-review "" --json

# 如果 manifest 里给 worker 配了 command，可以起受管终端；
# up 只起终端，不会让 worker 开始 poll
$B up --json
```

记下返回的：

- `root`：goal 线程
- `entry`：task 线程

`--acceptor` 必须是 `whoami.acceptors` 里授权的 actor；如果 lead 自己不在列表里，用配置的 acceptor，不要硬写一个未授权 ID。

然后：

```bash
$B next --json
$B read <id> --json
$B ack <id> --json
$B reply <root> --op "lead-1" "请按 entry 的描述实现并验证"
$B show <entry> --json
```

等待用短的 `--wait 5s`，并且只在自己的前台工具预算内；不要留后台 poller。

### 3.9 Worker 流程

worker 是 manifest 里的 Board agent，在自己的终端里执行：

```bash
B="herdr-compose board -f /abs/herdr-board.yml --agent worker-a --connections /abs/connections.yml"

$B whoami --json
$B next --json
$B read <entry> --json
$B claim <entry> --json                 # 记下 attempt
$B progress <entry> --attempt <attempt> --op p1 "picked up" --json
$B finish <entry> --attempt <attempt> --result result.json --json
$B reply <root> --op report-1 --json "completed on this machine"
```

- `claim` 后才能做共享工作
- `progress` / `reply` 只是 Board 状态，不会弹到任何终端
- 做不完就 `block` / `release` / `fail`，不要伪造 `finish`
- 同一台机器两个 agent 要用不同 `--agent` 和不同 state dir

### 3.10 为什么不能用 hc 推 Board

`herdr-board` 的硬规则：

> 任何 Board 消息、task、reminder、reply 都不得被 `hc send`、`hc keys`、历史读取或 session injection 推进终端。

如果没人 poll，工作就等着。这是设计，不是 bug。dispatcher 只负责把 **lead prompt** 发给 lead（Lightflow 任务内容），Board 内容一律由 lead/worker 自己 pull。

### 3.11 Subagent 模式

如果不需要跨机器，只需要一个 lead 在自己进程里拆子任务：

```yaml
- id: team
  type: agent
  mode: subagent
  title: Lead local subagents
  instructions: |
    Use your local subagent tool. Split the work, keep file boundaries,
    verify child reports, then complete with the aggregate.
```

Lead prompt 用 [agent-subagent-prompt.md](../integrations/dsh-lightflow/skill/use-lightflow/references/agent-subagent-prompt.md)。

- 不需要 `herdr-board` / token / Board 服务
- 子代理结果仍由 lead 自己校验，不能直接把子代理摘要当成事实
- 适合单机、文件边界清晰的任务

### 3.12 面板

Agent 节点带 `mode: board` / `subagent` 时，卡片会多一个 `BOARD` / `SUB` chip；inspector 里显示 mode。Loop 和 mode 可以同时使用：loop body 里的 agent 也可以设 mode。

---

## 4. 一次完整验收清单

### Loop

- [ ] `lightflow workflow define examples/loop-demo.yaml` 成功
- [ ] run 的 `progress.total` 等于展开后的节点数（示例是 9）
- [ ] 第一轮 task 是 `improve#1.critique`
- [ ] 完成第一轮后出现 `improve#2.critique`
- [ ] `task show` 的 `loop` 字段是 `{node_id:"improve", iteration:2, iterations:3}`
- [ ] 全部完成后 run 是 `succeeded`，面板 loop 卡变绿

### Board

- [ ] `herdr-compose board version` 是 0.2.4+
- [ ] 每台机器 `whoami` 的 team/channel/actor/profile 正确
- [ ] `doctor` 没有未授权的红项
- [ ] lead `run` 返回 `root` / `entry`
- [ ] worker `next` 能看到 entry，`claim` 返回 attempt
- [ ] `progress` / `finish` 成功，worker `reply` 能在 lead 的 `next` 里看到
- [ ] lead `show <entry>` 是 completed，`ack` 记录的是读到的 revision
- [ ] 全程没有用 `hc send` / `hc keys` 传 Board 内容

---

## 5. 常见问题

**`herdr-compose board` 不存在**

- 版本低于 0.2.4；升级 `herdr-compose`
- 或者你装的是另一个同名 layout 包；认准 `github:KonghaYao/herdr-compose`

**`wrong_board` / `profile_mismatch` / `identity_mismatch`**

- Board URL、team、channel、profile、actor、manifest agent 不一致
- 不要改 state 硬绕；先修配置，再清理旧 scope 的 state

**`forbidden` / `read_only`**

- principal 不在 `allowed_owners`
- Board token 没有对应权限

**`claim_lost` / `task_claimed`**

- 另一个 attempt 已经拥有 entry；不要新建 claim 覆盖
- 先 `show` / `wait`，必要时 `release`

**`unavailable`**

- Board 不可达；`ps`、缓存 `show`、本地 `ack` 还能用
- `next` / `inbox` / receipt posting 仍然需要 Board

**没人看到任务**

- 正常：Board 是 pure pull
- worker 需要自己运行 `next` / `inbox`
- 不要用 `hc send` 推 Board 内容

**面板没有 LOOP/BOARD chip**

- 插件是否 0.9.0
- 是否刷新了 DSH 页面
- 确认 workflow 版本是 0.5.0 定义的那一版

---

## 6. 相关文件

- [INSTALL.md](../INSTALL.md)：从零安装
- [examples/loop-demo.yaml](../examples/loop-demo.yaml)：loop 示例
- [examples/agent-board-demo.yaml](../examples/agent-board-demo.yaml)：board 示例
- [use-lightflow SKILL.md](../integrations/dsh-lightflow/skill/use-lightflow/SKILL.md)：dispatch skill
- [agent-board.md](../integrations/dsh-lightflow/skill/use-lightflow/references/agent-board.md)：Board 协议
- [agent-board-prompt.md](../integrations/dsh-lightflow/skill/use-lightflow/references/agent-board-prompt.md)：Board lead prompt
- [agent-subagent-prompt.md](../integrations/dsh-lightflow/skill/use-lightflow/references/agent-subagent-prompt.md)：subagent lead prompt
- [KonghaYao/herdr-compose](https://github.com/KonghaYao/herdr-compose)
- [Lightflow v0.5.0](https://github.com/KonghaYao/lightflow/releases/tag/v0.5.0)
