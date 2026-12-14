# Herdr Agent Bots（接入已在运行的 herdr agent）

2026-12-14

## 1. 范围

第一版只做「接入现有 agent」：把 herdr / hc 里**已经在运行**的 agent 终端接成 DS Bot 的一个 Bot。DS Bot：

- 不启动、不重启、不 kill、不接管该终端或它的 agent 进程；
- 只通过 `hc` 只读地看屏幕（`read` / `get`）、提交一条消息（`send`）、在用户停止时按一下停止键（`interrupt` → `keys esc`）；
- 终端的生命周期、权限策略、模型、上下文都由她的主人（用户或另一个 agent）负责。

不在本版范围：由 DS Bot 启动/管理 herdr 终端、herdr 内多 Bot 隔离、把 DS Bot 的 MCP 团队工具注入被接管的 agent、herdr 与 Lightflow agent 节点的自动派发（见 §8）。

## 2. 已核实的 hc 事实（本机）

- `herdr`、`hc` 位于 PATH（`/Users/konghayao/.local/bin/...`），herdr server 通过 `~/.config/herdr/herdr.sock` 与本机通信；远程机器由 hc 转发。
- `hc ls`（管道里默认 JSON，显式 `--json` 更稳）返回 `{ machines, terminals }`；terminal 字段：`address`（`t4`、`kk/t1d`、`pclab2/t1v`）、`agent`（`peri`/`zsh`/`bash`…）、`cwd`、`state`（`live`/`finished`）、`status`（`done`/`working`…）、`turn`、`where`。
- `hc get <addr>` 返回 `address`、`argv`、`cwd`、`foreground`、`labels`、`state`、`status: {app, state: 'done'|'working'}`、`status_ms`、`title`、`turn`、`screen`。
- `hc send <addr> <text>` 把文本粘贴进终端并按一次 Enter；`--json` 输出结构化结果；`--wait` 会一直等这次 send 启动的那一轮结束，`--timeout N` 给它一个秒级上限。本实现就用它，不再自己轮询（见 §3）。
- `hc send --wait` 的成功返回：`{ started, status, turn, wait: { ended, reason, status, terminal, turn, ... } }`；`wait.status === "working"` 表示 `--timeout` 到期而这一轮还没结束。
- `--if idle` 不能用于 peri：peri 空闲时 `status.state` 是 `done` 而不是 `idle`，hc 会返回 `status_mismatch`（"t1n is done, not idle"），所以发送前只做只读的 `hc get` 判断，不加 `--if`。
- 对 compose 出来的 agent（peri 等），`herdr agent list` 是空的，权威接口是 `hc`；不要试图从 herdr 的 agent surface 找它们。
- `hc read <addr> --json --lines N` 返回 `{complete, how, text}`：屏幕 + N 行历史，是 **TUI 渲染后的纯文本**，带 `│` gutter、框线、输入框和状态提示。
- `hc interrupt <addr>` 按停止键；`hc keys <addr> esc` 兜底。
- 只接入 `state === 'live'` 且 `agent` 不是 shell 的终端。

真机验证（2026-12-14，只读检查 + 一次 `send --wait`）：

- `hc ls` 返回 22 个 live 终端，其中 `peri` 16 个、`zsh/bash` 6 个；`t1s` 的 `status.state === 'done'`、`turn === 933`。
- `hc read t1s --json --lines 30` 的 `text` 为 `     │  无新指令…` 形式的 gutter 文本，底部含 `Bypass · peri · sonnet …`、`/: 命令 | Shift+Enter: 换行`、`◎ shell …` 等输入框/状态行。本实现据此设计文本清洗（§5）。
- `hc send --json --wait --timeout 60 -- pclab2/t1n '…'` 约 1 秒返回；stdout 形如
  `{"started":true,"status":"done","turn":5,"wait":{"children":[],"ended":true,"exit_code":null,"reason":"status","signal":null,"status":"done","terminal":"pclab2/t1n","turn":6}}`。
- 同一 peri 终端空闲时 `status.state === 'done'`；带 `--if idle` 会报 `status_mismatch`，所以不使用 `--if`。
- 回复里会混进看板行：`✓ 桥接连通性自检`、`1 个目标 · 1 个任务 · 0 个进行中`、`⠼ verification`、`✓ explorer`，以及 `▼` 分隔线和 `✻ 处理耗时 0s 继续`。清洗规则见 §5。

## 3. 引擎

新文件 `ds-bot/src/host/local-agents/herdr.js`：

- `HerdrEngine`（kind = `herdr`，`engines.js` 的 `KINDS` 增加一项）。一个 engine 实例对应一条 route，一个 DSH Session 对应 `HerdrSession`；`cliSessionId` 固定为终端地址，用作会话身份（见 §4 的重启行为）。
- `open(dshSessionId, { system })`：`hc get` 校验地址存在、`state === 'live'`、foreground 不是 shell、`status` 可读，否则抛 `LOCAL_AGENT_EXIT`，错误里带地址。每一轮开始前和 `hc send --wait` 返回后都会再做同样的检查：终端可能在发现后被回收成 shell，不能只信 `hc ls` 的旧结论。
- **`system`（Bot 的团队指令）不注入终端，engine 直接丢弃。** 取舍与依据：herdr 没有 system-prompt 通道，而这段文本是 DS Bot 自己的团队规则、工具说明和记忆，终端 agent 既没有这些工具也用不上这些规则；实测整段（约 1 万字符）被终端当成本轮请求读进去，还把真正的用户消息挤出粘贴预算（真机反馈：同一个 Bot 的多个 Session、宿主重启都会各注入一次，第 4 次收到同一大段）。不注入的代价是终端 agent 完全按它自己的指令行事，DS Bot 的团队指令与记忆更新对它不可见（`context-runtime.js` 仍声明 `instructionChannel: 'prompt'`，语义上应改成「不投递」，留作后续）；换来的是每轮只粘贴用户消息本身，不占预算、不会被误读。adapter 侧对应的「system 变化后在下一轮 prepend `Updated team instructions`」路径也跳过 herdr（`adapter.js` 一处分支），否则记忆一更新就会把整段 system 再贴进输入框。
- `prompt(session, blocks)`：把文本块拼成一条消息，先读基线，再用 `hc send --json --wait --timeout <剩余秒数> -- <addr> <text>` 提交并阻塞等这一轮结束（§3）。若同一会话在运行中又来一条消息，则排进队列，等当前轮结束后作为同一轮的下一次 prompt 发出（可 steer=false，见 §6）。
- `cancel(session)`：abort 掉正在阻塞的 `hc send --wait` 子进程，然后 `hc interrupt <addr>`，失败退回 `hc keys <addr> esc`；只按停止键，不 kill 终端。`abortSession/forget/close` 只停止等待，不碰终端。
- `toolRunning()` 恒 `false`、`canSteer()` 恒 `false`、`forkSupported = false`、不实现 `compact/fork/steer/instruct`：不支持的能力按现有 adapter 的降级路径走（compaction 报 unsupported、fork 报 unsupported、第二条消息排队）。
- `listModels()` 返回 `[{ id: 'default', name: 'CLI default' }]`：被接管的终端用她自己的模型，DS Bot 不代选。
- `noImages: true`：adapter 的图像能力查询据此把图片降级成文本占位（`hc send` 只能输入文本）。
- 同一 route 上的多个 DSH Session 共享终端：engine 内部用一条串行队列，避免两轮输入交错写进同一个 TUI。

### 发送与等待（hc send --wait）

1. `hc get` 取 `before`（`state`、`turn`、`status.state`），确认终端仍然 live、foreground 是 agent、status 可读。若 `status.state === 'working'`，说明别的轮次还在跑：emit `Waiting for the terminal…`，用 `waitIdle` 等它空闲（`pollMs` 只在这里用），再继续。
2. `hc read --json --lines 400` 取基线。基线必须在 send 之前读，本轮新增内容才是「用户消息回显 + agent 的思考/工具/正文」。
3. `hc send --json --wait --timeout <seconds> -- <addr> <text>`：`--timeout` 由 `turnTimeoutMs` 折算成秒（至少 1 秒），hc 负责等这次 send 启动的那一轮结束；子进程自身的超时是 `turnTimeoutMs + commandTimeoutMs`，只作为 hc 卡死时的安全网。**不加 `--if`**（peri 空闲时是 `done`，会被 hc 拒绝）。
4. 等待期间没有 `hc get` 轮询；每 `heartbeatMs`（默认 45s）emit 一次 `status: 'Working…'`，只是让 adapter 的 idle watchdog 不把慢轮当成卡死。发送前已经 emit 过一次 `Working…`。
5. 解析返回：
   - `ok !== true`、`hc send` 超时/无 JSON → emit error；
   - `started === false` → emit「did not start a turn; the message may not have reached it」；
   - `wait.status === 'working'`（hc 的 `--timeout` 到期）→ emit 现有的 turn 超时错误：说明终端可能仍在工作、可在终端里停止或再发一条查看；
   - `blocked`/`error`/`failed`/`cancelled` → emit「ended this turn with status "…"」；
   - `done` 或 status 缺失 → 继续。
6. 再 `hc get` 复核一次状态（终端可能已消失；若又变成 `working` 按超时处理，错误状态按上面的规则报错），然后 `hc read` 取新屏幕，`replyFromBaseline` 做 diff 并清洗（§5），按 4KB 分块 emit `text` 再 `done`。
7. 正文为空时：`started === true` 或 `turn` 增加说明这轮确实跑过，安静结束（可能只改了 chrome）；否则 emit「did not start a turn」错误。
8. 取消：adapter 调 `cancel()` → `session.stop()` abort 掉 `hc send --wait` 的子进程（`runProbeCommand` 会 SIGTERM/SIGKILL 它的进程组），随后仍按 `hc interrupt` → `hc keys esc` 停止终端里的 agent。只按停止键，绝不 kill 终端。
9. 超时只结束 DS Bot 的等待，不打断/不 kill 终端；错误文案说明终端可能仍在工作。
10. 所有事件走 session 的 `next()` 队列，与 Claude/Codex 引擎同一接口；异常一律 emit error，不抛出宿主进程。

## 4. 路由、发现与 Bot

- route：`local-herdr-<sanitize(address)>`；地址里的 `/`、大写、其他字符转成 `-`，空地址用地址哈希；冲突时追加 6 位地址哈希。`address ↔ route` 的映射持久化在 `state.localAgents.herdrRoutes`，保证同一个地址在重启后拿到同一条 route（不会因扫描顺序变化）。
- `install()` 的 `scan()` 每次都跑一次 `hc ls`（启动、Settings 打开、Create Bot 的 Refresh 都会触发）：过滤出 live、非 shell 的终端，注册成 route，更新 `local-agents` channel 的 `herdr` 列表。`hc` 不在、server 挂了、JSON 坏了都返回空列表，不写 warning、不影响其他本地 agent 的发现。
- `engineOf(...)` 增加 `herdr` 规格数组参数；`isLocalAgentRoute` 认 `local-herdr-` 前缀，因此已绑定这类 route 的 Bot 即使终端暂时消失也会走「本地 agent」路径，而不是被当成陌生 provider。
- 终端消失后 route 仍对已在使用它的 Bot 保留（`servedRoutes` 里包含 used route），turn 时 `open/get` 报「终端已不在运行」。列表只显示当前 live 的终端。
- Bot 创建/切换引擎：`local-agents` 响应新增 `herdr: [{ route, address, agent, cwd, name, status, turn }]`；前端 `agent-cards.js` 把它并入本地 agent 列表，卡片显示 `Herdr · <地址> · <agent>`，第二行显示终端 cwd（没有 sign-in/version，因为 DS Bot 不管登录）。
- 重启行为：Bot 记录里存 `route` + `cliSessionId = 地址`；宿主重启后按地址重新 attach，adapter 不会把整段对话 replay 进终端（`priorCliId` 等于地址）。若用户在同一个地址换了 agent/新开对话，DS Bot 无从得知，会被当成同一个会话——已知限制。
- 因为 route 是真实 LLM provider，普通聊天、群聊、委派、Bot 自己的所有 Session 都自然走该引擎，无需另外改 turns/group 逻辑。
- DS Bot 的权限预设（read-only / workspace-write / review）对终端内 agent **不生效**；终端 agent 自己的权限策略说了算。设计说明与 UI 文案不暗示 Sandbox 生效。

## 5. 从 TUI 文本里切出回复

`hc read` 给的是 `peri` 等 TUI 的渲染结果，不是消息流。`replyFromBaseline(baseline, current, sent)`：

1. **屏幕 diff**：按行比较。若新屏幕以基线整体为前缀（最常见的追加），取余下部分；若终端滚动导致基线开头被截掉，则找「基线的一段后缀恰好是新屏幕开头」的最长匹配（最多回看 2000 行）；都不匹配时退化为逐行最长公共前缀。因此正常追加不会重复上一轮内容，滚动后也不会把整屏旧内容当新回复。
   - 基线在 **发送前** 读取，所以本轮新内容 = 用户消息回显 + agent 的思考/工具/正文。
2. **清洗每一行**：
   - 去掉 ANSI 转义与 `│ ┃ ║` gutter；
   - 丢掉纯框线（`╭─╯`、`──────`、`└` 等）；
   - 丢掉 TUI 提示/状态行：`▸`/`❯`/`✻`/`✔`/`◼`/`▼` 开头的 activity/todo 行、`Thought for 0s · N lines`、`Bypass · …`、`/: 命令 | Shift+Enter …`、`MEM … ctx …`、`处理耗时`、单独的 `复制`/`继续`、模式/输入框行；
   - 丢掉 peri 的看板/进度行：`✓`/`✗`/`✘` 后跟空白与任务名（如 `✓ 桥接连通性自检`、`✓ explorer`）、U+2800–U+28FF 开头的 braille 进度（如 `⠼ verification`）、`^\s*\d+\s*个(?:目标|任务)` 的汇总（如 `1 个目标 · 1 个任务 · 0 个进行中`）。这些模式都要求行首/数字+「个」，正文里以 `✓tight` 或句子中间的「个目标」不会被误删；
   - 去掉右对齐的耗时后缀（`… 0.1s`）与行尾空白。
3. **提示回显**：新内容开头若与刚发送的 prompt 逐行匹配（允许 TUI 换行造成的截断），丢掉这段回显。
4. 连续空行折叠、首尾去空。清洗后为空（只有 chrome 变化）时回退到「去 gutter 的原始新增行」，保证一轮不会悄悄没有回复。
5. 正文按 4KB 分块 emit `text`；TUI 的硬换行不重排——一段话可能保持终端宽度处的断行，这是已知限制。

## 6. 失败、取消与超时

- 发送失败、`hc` 不可用、消息超过粘贴上限、JSON 解析失败：emit error，结束本轮，宿主不受影响。
- 粘贴上限：终端把一次粘贴截断在 10000 字符，且只在屏幕上提示（「粘贴已截断至 10000 字符」），agent 会拿着半截任务照常作答。engine 在发送前检查 `HERDR_MAX_PROMPT_CHARS = 9000`（对 10000 的约 10% 余量，`HERDR_PASTE_LIMIT_CHARS` 记录真实上限），超过就直接抛 `LOCAL_AGENT_INVALID`，错误里写明这条消息多少字符、上限多少，**一条 `hc` 命令都不发**（连 open 之后的 `get`/`read` 都不做），绝不静默截断。
- 终端消失（`hc get` 失败或 `state !== live`）：`LOCAL_AGENT_EXIT`，错误里带地址。
- 用户停止：adapter 调 `cancel()` → abort 掉阻塞中的 `hc send --wait` 子进程 → `hc interrupt` → 失败退回 `esc`；DS Bot 立即停止等待，不 emit done/error 给已中止的轮次。终端里 agent 是否真的停下由她自己的停止键决定。
- DS Bot 关闭会话（`abortSession`/`forget`）：只停止等待（含 kill 掉自己的 `hc send --wait` 子进程），绝不按键。
- 超时：见 §3，只结束等待。
- 同一终端被两个 Bot 共用时，engine 串行发送；若终端正在忙，DS Bot 发过去的消息会排进 TUI 自己的输入队列（hc send 会等用户未完成的草稿），行为保守、不抢输。

## 7. 安全性

- 不 spawn/kill 终端进程，不写 herdr 配置，不碰 `~/.dsh`；只执行只读的 `hc ls/get/read` 与用户要求的 `send --wait/interrupt/keys`（以及本实现自己 `hc send` 子进程的 abort）。
- 不把 DS Bot 的 MCP 团队工具、secret、模型凭据注入终端：被接管的 agent 用它自己的权限与工具。
- Bot 无法通过本功能获得终端的 shell 权限之外的能力；`send` 只是替用户在输入框里打字（hc 会等用户草稿，避免打断人）。
- 远端地址（`machine/terminal`）同样只走 hc 转发；本机与远端行为一致。

## 8. 后续

1. 由 DS Bot 启动/管理 herdr 终端（`hc run --bg`），并负责生命周期、恢复与清理。
2. herdr 与 Lightflow 的 agent 节点打通：Lightflow 的 `agent` 节点可直接派发到 herdr 终端，tc 完成结果回填。
3. 更精确的回复提取：优先解析 agent 的结构化输出（若 herdr 提供 events/screen diff 接口），把 activity 行转为 reasoning/activity 事件而不是丢弃。
4. 终端 ↔ 会话身份：支持在终端内切换 agent/新开会话时自动识别并提示用户。
5. Settings → Local agents 页单独列出 herdr 终端及连接状态（当前只在 Create Bot/引擎列表可见）。
