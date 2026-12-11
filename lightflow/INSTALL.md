# 从零安装：DeepSeek Harness + Lightflow + herdr

这份文档给**第一次接触的人**用：装好 DeepSeek Harness（DSH），接上 Lightflow 插件，配置好 `lightflow` 和 herdr worker，最后验证「DAG 派发任务」整条链路。

装完后你会得到：

| 组件 | 作用 |
| --- | --- |
| DeepSeek Harness | agent 运行环境；提供对话、工具和右侧 Workflows 面板 |
| `lightflow` CLI + daemon | 本地 YAML DAG 工作流和任务状态机 |
| `@konghaoyao/dsh-lightflow` | DSH 插件：9 个 Lightflow 工具 + 面板 + 自动加载 `use-lightflow` skill |
| herdr + `hc` | 长驻终端 / coding agent；`use-lightflow` 把每个 task 派发给它 |

版本基线（本文验证过的组合）：

- DSH：`0.2.2-rc.5`（桌面版或 `@deepseek-ai/dsh` CLI）
- Lightflow：`0.5.0`
- 插件：`@konghaoyao/dsh-lightflow` `0.9.0`
- herdr：`0.9.5`，`hc`：`0.1.22`
- Node.js：`>= 24.9.0`（只用 CLI 安装 DSH 时需要）
- Bun：`>= 1.4`（从源码构建 Lightflow 时需要）

---

## 最短路径（已经装好 DSH 的人）

1. 装 CLI：`mise use -g github:KonghaYao/lightflow@0.5.0`
2. DSH **Plugins → Add plugin**：
   `github:KonghaYao/DS-Bot#path:/lightflow/integrations/dsh-lightflow`
3. 启用 `@konghaoyao/dsh-lightflow`，刷新页面
4. `hc ls` 找一个空闲 herdr agent，然后说：
   “用 use-lightflow，把任务派给 t1q”

下面是从零开始的完整步骤。

---

## 0. 前置条件

- macOS 或 Linux（Lightflow daemon 依赖 Unix 的 daemon lock / 后台进程）
- 能访问 GitHub
- 有一个可用的模型账号或 DeepSeek API Key（DSH 首次启动时配置）
- 如果要派发任务：一个 herdr 里能跑起来的 coding agent（Claude Code、Codex、Pi 等都可以）

先确认：

```bash
node --version      # 仅 CLI 安装 DSH 时需要 >= 24.9.0
git --version
```

---

## 1. 安装 DeepSeek Harness

### 方式 A：桌面版（推荐给日常使用）

从 DeepSeek 官方渠道获取并安装 DeepSeek Harness 桌面版（如果你已经在用桌面版，直接跳到下一步）。打开后按首次启动引导登录，或在设置里填入 DeepSeek API Key。**先发一条普通消息确认模型可用**，再继续装插件。

> 桌面版的下载地址随官方发布渠道变化，本文不绑定某个安装包链接；没有桌面版时用下面的 CLI/Web 方式，功能一致。

### 方式 B：CLI / Web

需要 Node.js `>= 24.9.0`：

```bash
npm install -g @deepseek-ai/dsh@latest
dsh --version
```

启动 Web：

```bash
dsh web
```

终端会打印访问地址（类似 `http://127.0.0.1:xxxx`）。打开后登录/配置模型，发一条消息确认可用。

> 桌面版的 profile 由 Electron 应用管理，`dsh plugin` 不能直接改它；桌面用户统一走界面里的 **Plugins**。CLI/Web 用户可以用 `dsh plugin --profile web ...`。

---

## 2. 安装 Lightflow CLI

推荐用 mise：

```bash
mise use -g github:KonghaYao/lightflow@0.5.0
lightflow --version
```

应输出 `lightflow 0.5.0`。

没有 mise 就下载对应平台的 release：

- <https://github.com/KonghaYao/lightflow/releases/tag/v0.5.0>

```bash
VERSION=0.5.0
TARGET=aarch64-apple-darwin   # 按平台替换
BASE="https://github.com/KonghaYao/lightflow/releases/download/v${VERSION}"

curl -LO "${BASE}/lightflow-${VERSION}-${TARGET}.tar.gz"
curl -LO "${BASE}/SHA256SUMS"
# macOS
shasum -a 256 -c --ignore-missing SHA256SUMS
# Linux
# sha256sum --check --ignore-missing SHA256SUMS
tar -xzf "lightflow-${VERSION}-${TARGET}.tar.gz"
sudo mv lightflow /usr/local/bin/        # 或放到 ~/.local/bin/
lightflow --version
```

> 插件要求 **Lightflow 0.5.0 或更新**（0.5.0 是 TypeScript 版本，包含 loop 和 Agent board 模式）。
>
> Loop 与 Board 的完整用法见 [docs/loop-and-board.md](docs/loop-and-board.md)。

---

## 3. 安装 DSH 插件

插件包名：`@konghaoyao/dsh-lightflow`。它同时包含：

- 9 个 agent 工具（workflow / run / task）
- 右侧 **Workflows** DAG 面板
- 内置 `use-lightflow` skill（插件激活时自动注册，不需要手动拷贝）

### 桌面版

1. 打开 **Plugins**
2. 点 **Add plugin**
3. 粘贴 Git spec：

   ```text
   github:KonghaYao/DS-Bot#path:/lightflow/integrations/dsh-lightflow
   ```

4. 安装完成后确认 **`@konghaoyao/dsh-lightflow`** 和它的 `lightflow` row 都是启用状态

> `#path:/lightflow/integrations/dsh-lightflow` 不能少：插件是仓库里的子目录，不是仓库根。

### CLI / Web profile

```bash
dsh plugin --profile web add \
  'github:KonghaYao/DS-Bot#path:/lightflow/integrations/dsh-lightflow'
```

然后在 **Plugins** 里启用 `@konghaoyao/dsh-lightflow` bundle。

### 本地开发（可选）

```bash
git clone https://github.com/KonghaYao/DS-Bot.git
cd DS-Bot/lightflow/ts
bun install
bun run build
# 产物：ts/dist/lightflow
```

在 DSH **Plugins → Add plugin** 里选择绝对路径：

```text
<repo>/integrations/dsh-lightflow
```

本地 link 适合改代码；普通使用走上面的 Git spec 即可。

安装/更新插件后，**刷新一次 DSH 页面**，让浏览器加载新的 client 半（右侧面板）。

---

## 4. 配置

### 4.1 默认配置

插件默认：

```yaml
config:
  binary: ''
  dataDir: ''
```

- `binary` 为空时不写死路径，按以下顺序查找：
  1. 配置里的 `binary`
  2. 环境变量 `LIGHTFLOW_BIN`
  3. `~/.local/bin/lightflow`
  4. `~/.local/share/mise/shims/lightflow`
  5. `~/.cargo/bin/lightflow`
  6. `/opt/homebrew/bin/lightflow`
  7. `/usr/local/bin/lightflow`
  8. `PATH` 里的 `lightflow`
- `dataDir` 为空时用 `~/.lightflow`。第一次调用 workflow/run/task 工具会自动启动 daemon（默认 `127.0.0.1:8787`），并保持运行。

正常用 mise 或 release 装到常见路径后，**不需要改配置**。

### 4.2 非标准路径

如果 `lightflow` 在别的位置，二选一：

**A. 环境变量**（对启动 DSH 的进程生效）：

```bash
export LIGHTFLOW_BIN=/opt/lightflow/lightflow
export LIGHTFLOW_HOME=/Users/me/.lightflow
```

**B. 覆盖插件配置**（写进 profile 的 patch，桌面版是 `~/.dsh/profiles/desktop/cordis.patch.yml`）：

```yaml
- id: lightflow
  name: '@konghaoyao/dsh-lightflow'
  config:
    binary: /opt/lightflow/lightflow
    dataDir: /Users/me/.lightflow
```

改完后重新加载插件。

### 4.3 端口

daemon 默认 `8787`。被占用时，在启动 DSH 的环境里设置：

```bash
export LIGHTFLOW_PORT=0   # 或 18787
```

`0` 表示随机端口，实际端口见 `~/.lightflow/daemon.json`。

---

## 5. 安装 herdr 和 worker

`use-lightflow` 的派发对象是 herdr 里的 agent，不是 DSH 自己的 subagent。

1. 从 <https://herdr.dev> 安装 Herdr，确认 `herdr` 和 `hc` 在 `PATH`：

   ```bash
   herdr --version
   hc --version
   ```

2. 在 Herdr 里开一个 workspace/pane，启动一个 coding agent（Claude Code、Codex、Pi 等）。

3. 查看终端和 agent 地址：

   ```bash
   hc ls
   ```

   找到目标 agent 的地址（例如 `t1q`）和 `where`（workspace / 序号）。

4. 确认它空闲：

   ```bash
   hc get t1q
   ```

   `status.state` 为 `done` 或 `idle` 才可以接新任务。

> 一个终端同一时刻只接一个 task；要并行就准备多个 agent 地址（例如 `t1q`、`t1t`）。

---

## 5.1 可选：Board 多环境协作（herdr-compose 0.2.4+）

`use-lightflow` 的 `mode: board` 使用 KonghaYao 的
[`herdr-compose`](https://github.com/KonghaYao/herdr-compose) 0.2.4+ 自带的
`herdr-compose board`。它是 **pure pull**：Board 消息不会推进任何终端，worker
必须自己运行 `next`/`inbox`。

```bash
mise use -g github:KonghaYao/herdr-compose@0.2.4
herdr-compose version
herdr-compose board -h
```

每台机器需要自己的 `herdr-board.yml`、`connections.yml` 和 token；Board 服务
可以是托管的，也可以本地用 `@vercel/board` 起。配置和命令以
`herdr-compose board -h` 为准；`doctor` 会检查身份、权限和连接。

不需要 Board 时，单 agent 和 loop 模式完全不受影响。

## 6. 验证安装

在 DSH 里新建一个会话，依次确认：

- [ ] `lightflow_workflow_list` 能返回列表（空列表也算成功，说明 binary 和 daemon 正常）
- [ ] skill 目录里能看到 `use-lightflow`；直接说「use-lightflow」能触发
- [ ] 右侧栏出现 **Workflows** 面板；点开能看到 DAG
- [ ] `hc ls` 能看到你的 worker 地址

### 看一次 DAG 进度（可选）

```bash
curl -L -o /tmp/progress-demo.yaml \
  https://raw.githubusercontent.com/KonghaYao/lightflow/main/examples/progress-demo.yaml
lightflow workflow define /tmp/progress-demo.yaml
lightflow workflow run progress-demo
```

`progress-demo` 纯 delay、自动跑完（约 5 分 45 秒），面板里能看到节点从琥珀 `waiting` 变绿 `succeeded`。

---

## 7. 第一次派发任务

先在终端里拉取并定义示例工作流（只需一次）：

```bash
curl -L -o /tmp/content-demo.yaml \
  https://raw.githubusercontent.com/KonghaYao/lightflow/main/examples/content-demo.yaml
lightflow workflow define /tmp/content-demo.yaml
```

然后在 DSH 里直接说：

> 用 use-lightflow，把 `content-demo` 跑一遍，topic 用“第一次派发”，任务派给 herdr 的 `t1q`

skill 会按这个循环执行：

1. `lightflow_run_start` 启动 run
2. `lightflow_task_list` 找到 waiting task
3. 写 `/tmp/lightflow-dispatch/<run-id>/<node>-input.json`
4. `hc send t1q --wait --timeout 420 "$(cat prompt.txt)"`
5. 读 worker 写回的 `<node>-output.json`
6. `lightflow_task_complete` 回填 `summary` / `output` / `content`

完成后：

- `lightflow_run_show` 显示 `succeeded`
- `lightflow_task_list` 为空
- 右侧面板对应节点变绿；有 `content` 的节点带 **TXT**，点节点在 popover 里查看/复制

也可以先跑内置模板：

```text
lightflow_workflow_define(yaml=skill 里的 references/workflow-template.yaml)
```

---

## 8. 常见问题

**插件安装失败 / 无法访问 GitHub**

- 确认能 `git ls-remote https://github.com/KonghaYao/DS-Bot.git`
- 公司网络/代理下，改用本地 clone + 选择 `lightflow/integrations/dsh-lightflow` 目录
- spec 必须是 `github:KonghaYao/DS-Bot#path:/lightflow/integrations/dsh-lightflow`

**插件装了但工具不可用**

- 确认 bundle 和 `lightflow` row 都启用
- 刷新 DSH 页面
- 调 `lightflow_workflow_list` 看具体报错

**`cannot execute Lightflow binary ... not found`**

- `lightflow --version` 在本机是否可用
- 是否在插件查找路径里；否则设 `LIGHTFLOW_BIN` 或配置 `binary`
- 注意 DSH 桌面进程不一定继承登录 shell 的 `PATH`，优先放 `~/.local/bin` 或用绝对路径

**`daemon failed to start: Address already in use`**

- 8787 被别的 daemon 占用：
  ```bash
  lightflow --data-dir ~/.lightflow stop
  ```
- 或换端口：`export LIGHTFLOW_PORT=0`

**skill 里没有 `use-lightflow`**

- 插件版本是否 `>= 0.9.0`（循环面板 + TypeScript 构建 + 内置 skill）
- 插件是否启用；禁用再启用应看到 skill 消失/出现
- 不要同时在 `~/.agents/skills/use-lightflow` 放一份同名文件系统 skill，避免重复
- 刷新或重启 DSH

**`hc send` 卡住 / worker 不接活**

- `hc get <addr>` 看是否 `working`/`blocked`
- `hc read <addr>` 看屏幕
- 不要对不确认的 agent 用 `--force`
- 一个终端不要同时派两个 task

**面板没出现**

- 插件安装/更新后刷新页面
- 仍没有就重启 DSH；client 半需要新的模块加载
- 面板只读，不会启动 daemon；先调用一次 `lightflow_workflow_list` 启动

**旧 daemon / 旧 CLI**

- 升级到 Lightflow 0.5.0+；`content` 字段和 `--reply` 文本提交需要新版
- 停掉旧 daemon 再让新 CLI 自动启动：
  ```bash
  lightflow stop
  ```

---

## 9. 更新与卸载

**更新 Lightflow CLI**

```bash
mise use -g github:KonghaYao/lightflow@0.5.0
# 或安装更新的 release
```

**更新插件**

- 桌面版：**Plugins → Add plugin** 重新安装同一个 Git spec
- CLI/Web：重跑 `dsh plugin --profile web add ...`，再在 **Plugins** 里确认启用

**卸载插件**

- 在 **Plugins** 里移除 `@konghaoyao/dsh-lightflow`
- 卸载不会停 daemon；需要时：
  ```bash
  lightflow stop
  ```
- 卸载不会删除 `~/.lightflow` 里的 workflow / run 数据

---

## 10. 文件与路径速查

| 内容 | 路径 |
| --- | --- |
| Lightflow 数据 | `~/.lightflow/lightflow.db`、`daemon.json`、`daemon.log` |
| 默认 API / UI | `http://127.0.0.1:8787` |
| 插件源码 | `integrations/dsh-lightflow/` |
| 内置 skill | `integrations/dsh-lightflow/skill/use-lightflow/` |
| 派发临时文件 | `/tmp/lightflow-dispatch/<run-id>/` |
| 桌面 profile | `~/.dsh/profiles/desktop/` |

更多开发细节见仓库 [README](README.md)；插件自己的说明见 [integrations/dsh-lightflow/README.md](integrations/dsh-lightflow/README.md)。
