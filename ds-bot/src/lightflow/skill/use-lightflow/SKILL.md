---
name: use-lightflow
description: 通过 Lightflow DAG 把任务派发给 herdr 里的 agent：定义/启动 workflow，轮询 waiting task，用 hc 驱动 worker，校验结果并回填 completion。当用户说“用 lightflow 派发”“lightflow + herdr”“让 herdr agent 跑 workflow”“把任务分给几个终端”“use-lightflow”，或要运行一个有依赖关系的多 agent 任务图时使用。
---

# Use Lightflow + herdr

Lightflow 是 DAG 和状态机，herdr 是 worker 池。你是 **dispatcher**：拆任务、启动 run、把每个 waiting task 交给一个 herdr agent，并回填结果。业务工作由 worker 完成；你只做编排、文件传递、校验和 completion。

## 0. 先确认

- Lightflow 可用：调用 `lightflow_workflow_list`。失败时用 `lightflow --version` / `lightflow --json status` 排查；没有插件工具就用 CLI 等价命令。
- herdr 可用：`hc ls` 列出终端；`hc get <addr>` 看状态，`status.state` 为 `done` 或 `idle` 才能接新任务。
- 目标明确：用户指定 agent 地址就用它；没指定就列出 `hc ls` 让用户选。不要猜，不要碰无关 workspace 的 agent。

完成标准：至少一个可用 worker，workflow/run 目标明确。

## 1. 准备 workflow

复用已有 workflow，或按任务图写 YAML：

- `agent` 节点承载 worker 工作；`needs` 表达依赖；`join` 会自动等齐上游；`policy.on_failure` 决定 reject 后是否终止。
- 每个 agent 节点的 `instructions` 写清交付物、输出形状、失败条件。
- 有结构化结果就声明 `output.fields`；只有长文本就省略 output schema，让 worker 提交 `content`。
- 启动 run 时必填 `description`：用用户的语言写一句简短可读的目标摘要（不超过 2000 字符，不写 run id、hash 或原始 JSON），它会显示在 Lightflow 面板的 run 列表、选择器和详情里。

```text
lightflow_workflow_define(yaml)
lightflow_run_start(workflow, description, input)
```

完成标准：拿到 run id，`lightflow_run_show` 显示 `running`。

工作流模板见 [references/workflow-template.yaml](references/workflow-template.yaml)。

### Loop

固定次数的重复体用 `loop` 节点折叠：

```yaml
- id: improve
  type: loop
  iterations: 3
  needs: [draft]
  body:
    - id: critique
      type: agent
      ...
    - id: revise
      type: agent
      needs: [critique]
      ...
```

- `iterations` 1..100，`body` 非空；body 内节点只能依赖同一 body 的节点，body 根节点在 loop 的 `needs` 之后启动。
- 每轮 body 跑完才进入下一轮；上一轮的 sink 会成为下一轮根节点的 upstream，所以可以在 `upstream` 里读上一轮结果。
- 同一轮内用 `needs` 表达顺序；loop 节点本身只是完成标记，不产生 agent task。
- 面板把 loop 画成一张带 `×N` 的折叠卡片；body 的 agent task 仍会在 `lightflow_task_list` 里逐轮出现。

模板见 [references/loop-template.yaml](references/loop-template.yaml)。

### Agent 节点：board / subagent 模式

`agent` 节点可以带 `mode`：

```yaml
- id: team
  type: agent
  mode: board          # single | board | subagent
  title: Lead the team
  instructions: ...
```

- `mode: single`（默认）：沿用普通 worker，一个 task 一个 agent。
- `mode: board`：这个 task 是 **lead**。它用 `herdr-compose board`（0.2.4+）创建一个 Board goal/entry，worker 是 `herdr-board.yml` 里的其他 agent；lead 轮询 `next`/`inbox`，`read`/`ack`/`reply`/`show`，最后把结果回填 Lightflow。
- `mode: subagent`：lead 用自己环境里的 subagent 工具（Claude Code Task、Pi subagents 等）在进程内拆分；不需要 Board。

Board 是 **pure pull**：`herdr-compose board` 绝不把 Board 消息、task、reply 推进终端；不要用 `hc send`/`hc keys` 传 Board 内容。worker 只有自己运行 `board next`/`inbox` 才能看到工作。

`mode: board` 的输入至少包含 board manifest、connections、lead agent 名；模板见 [references/agent-board.yaml](references/agent-board.yaml)，完整流程见 [references/agent-board.md](references/agent-board.md)，lead prompt 见 [references/agent-board-prompt.md](references/agent-board-prompt.md)。



## 2. 派发循环

轮询 `lightflow_task_list(run_id)`。对每个 waiting task：

1. `lightflow_task_show(task_id)`，读 `instructions`、`run.input`、`upstream`、`reply_spec`，并检查 `mode`。
   - `mode: board` / `mode: subagent`：用对应 lead prompt，而不是普通 worker prompt；board 模式下不要用 hc 传 Board 内容。
2. 建 `/tmp/lightflow-dispatch/<run-id>/`，写 `<node>-input.json`：任务说明、run input、upstream、`reply_spec`、输出文件路径。不要依赖 worker 自己去查 Lightflow。
3. 写 `<node>-prompt.txt`（模板见 [references/worker-prompt.md](references/worker-prompt.md)），只让 worker 读输入文件、写输出文件、回 `DONE`。不要把大段内容直接贴进终端。
4. 发给指定 worker：

   ```bash
   hc send <addr> --wait --timeout 420 "$(cat /tmp/lightflow-dispatch/<run-id>/<node>-prompt.txt)"
   ```

   `--wait` 会等到这一轮结束；结果里带新的 turn 号。若用 `hc send` 不带 `--wait`，再 `hc wait <addr>`。
5. 读 `<node>-output.json`，校验 JSON 和 `reply_spec.output.fields`（或 `content`/`summary`）。缺文件、非法 JSON、字段不符，发一次带错误说明的纠正 prompt，再读一次。
6. `lightflow_task_complete`：`decision: approve`，`summary` 用 worker 的摘要，`output`/`content` 按 `reply_spec`，`actor: "dsh-lightflow-<addr>"`。

完成标准：该 task 进入终态，`lightflow_task_list` 不再返回它。然后继续轮询——join 可能刚释放下一个 task。

## 3. 并行派发

- 同一个 herdr 终端同一时刻只接一个 task，否则两轮会串话。
- 多个 task 同时 waiting 且你有多个 worker 地址时，一个 task 配一个地址，各写各的输入/输出文件，并行发 `hc send --wait`（后台 job 或 `&` + `wait`）。
- 有依赖的节点不要提前派发；等 `task_list` 真正释放。

## 4. 收尾

- 轮询直到 `lightflow_run_show` 为 `succeeded` / `failed` / `cancelled`，且 `lightflow_task_list` 为空。
- 汇报：run id、每个 node 的 worker 地址与 turn、decision、输出文件路径、content 摘要。
- 保留 daemon；需要停止时 `lightflow stop`。DSH 右侧 Workflows 面板可看 DAG、节点状态和提交的 content（TXT/popover）。

## 失败处理

- worker 输出缺失/非法：只纠正一次；仍失败就 `lightflow_task_complete` 用 `reject`，summary 写真实原因。不要伪造结果。
- worker `working`/`blocked`：`hc read <addr>` 看清楚；不要 `--force`，除非用户明确要求。
- completion 409：别人先完成了。读 `task_show`/`run_show`，不要换 payload 重试。
- 不要向未确认的 agent 发 prompt；不要 `hc kill`/`hc keys` 等控制命令，除非用户明确要求。
- 超时：`hc send --wait --timeout` 只代表这一轮检查点，不代表失败；先 `hc get` 看状态，再决定继续等还是 reject。

## 参考

- [references/worker-prompt.md](references/worker-prompt.md) — 发给 herdr worker 的短 prompt 模板
- [references/workflow-template.yaml](references/workflow-template.yaml) — 带 content 和依赖的最小 workflow
- [references/loop-template.yaml](references/loop-template.yaml) — 固定次数 loop 的 YAML 模板
- [references/agent-board.md](references/agent-board.md) — `mode: board` 的 Board 协作协议
- [references/agent-board-prompt.md](references/agent-board-prompt.md) — Board lead prompt
- [references/agent-subagent-prompt.md](references/agent-subagent-prompt.md) — local subagent lead prompt
- [references/agent-board.yaml](references/agent-board.yaml) — board 模式 workflow 模板
- `INSTALL.md` (repo) — 安装 Lightflow CLI 和 DSH 插件
