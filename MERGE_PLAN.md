# DS-Bot × Lightflow 合并方案与记录

- 日期：2026-12-11
- 状态：阶段 2 已执行，合入 fork（KonghaYao/DS-Bot）的 `dev`；不向上游 Fei-Craft/DS-Bot 发 PR，`main` 未动
- 基线 commit：`dev` = `cf2a01917`；lightflow 并入的是 `82604fdcb`（tag `v0.5.0`）
- 拍板记录：Chief 定案 **1A / 2A / 3A / 4A**（结论见 §10）；**1A 已被 §11 的 1B（单 bundle 内嵌）取代**，以 §11 为准

## 1. 结论（当前形态，见 §11）

**单仓库、单 bundle：profile 只挂 `ds-bot`，lightflow 的 9 个工具、技能与两条路由由它提供。**

- `lightflow/` 用 `git subtree`（不 squash）并入 DS Bot 根目录，保留 20 个提交的完整历史，作为源码与历史留存。
- lightflow 的 host 侧能力已复制进 `ds-bot/src/lightflow/`，由 `ds-bot/cordis.patch.yml` 以 `id: lightflow` / `name: ds-bot/lightflow` 挂载；app 的 `BUNDLES` 只剩 `ds-bot`。
- `lightflow/` 不再作为 bundle 挂载，app 也不再依赖 `@konghaoyao/dsh-lightflow`。
- 下节 §2 起的清单描述的是 1A 阶段的落地，其中「app 层挂载」已被 §11 取代。

## 2. 实际落地清单

| 文件 | 改动 |
| --- | --- |
| `lightflow/**`（79 个文件） | git subtree 并入：`ts/`（Bun 引擎）、`integrations/dsh-lightflow/`（DSH 插件，含已入库 `build/`）、`examples/ docs/ migrations/ ui/ scripts/`、`README.md`、`INSTALL.md`、`.github/workflows/release.yml`、`.gitignore` |
| `lightflow/LICENSE` | 新增 Apache-2.0 全文，附录版权行填 `Copyright 2026 KonghaYao` |
| `NOTICE` | 新增「Lightflow (merged into this repository)」段：来源仓库、并入 commit `82604fdcb`、版权人授权、**明确源仓库无 LICENSE、许可证由版权人本次授予**、引擎是外部 CLI |
| `app/package.json` | dependencies 增 `"@konghaoyao/dsh-lightflow": "file:../lightflow/integrations/dsh-lightflow"` |
| `app/package-lock.json` | 同步该依赖（`node_modules/@konghaoyao/dsh-lightflow`，0.9.0） |
| `app/src/profile.mjs` | `BUNDLES` 末尾加 `'@konghaoyao/dsh-lightflow'`，注释说明 |
| `app/electron-builder.yml` | `asarUnpack` 加 `node_modules/@konghaoyao/dsh-lightflow/skill/**`（技能体要被 Bot / 本地 CLI 从磁盘读） |
| `.github/workflows/test.yml` | 新 lane `lightflow`：`changes` 输出 + `^lightflow/` 触发 + 新 job（bun 1.4.2 → `bun install --frozen-lockfile` → `bun test` → 重编译插件 → `git diff --exit-code` 校验入库 `build/` 与源码一致）+ `result` 聚合闸门 |
| `README.md` / `README.zh.md` | 新增「Workflows (Lightflow) / 工作流（Lightflow）」小节：能力、外部 CLI 依赖与安装方式、面板缺口 |
| `MERGE_PLAN.md` | 本文件 |

未带进来（本来就不 tracked，或已确认排除）：`ts/node_modules/`、`ts/dist/`、`.DS_Store`、`INSTALL_副本.md`。`lightflow/integrations/dsh-lightflow/build/` 保留——与 `ds-bot/client.js` 同一约定：产物入库，改了源码必须重编译一起提交。

命令（可复现）：

```sh
git remote add lightflow git@github.com:KonghaYao/lightflow.git
git fetch lightflow
git subtree add --prefix=lightflow lightflow/main
# 后续跟进上游
git subtree pull --prefix=lightflow lightflow main
```

## 3. 运行时约束：引擎是外部 CLI（不可合并点）

- `lightflow/ts` 是 **Bun 专用**引擎：`bun:sqlite`、`bun:ffi`、`Bun.serve`、`Bun.spawn`；产出单文件 `lightflow` 二进制（CLI + daemon + SQLite + HTTP API）。DSH / Electron 是 Node 运行时，**引擎不能作为库并入进程内**，本方案也不尝试。
- DSH 插件（`lightflow/integrations/dsh-lightflow/build/index.js`）是 CLI 的类型化适配器：每次工具调用 `execFileSync(lightflow, ['--json', ...])`，YAML/JSON 走 stdin。
- 二进制解析顺序：bundle 配置 `binary` → `LIGHTFLOW_BIN` → `~/.local/bin/lightflow`、mise shims、`~/.cargo/bin`、`/opt/homebrew/bin`、`/usr/local/bin` → PATH。
- **版本锁定：0.5.0**（本机 `~/.local/bin/lightflow`；mise：`github:KonghaYao/lightflow@0.5.0`）。不 vendor 分平台二进制。
- **人工兜底**：CLI 不存在时工具直接报 `cannot execute Lightflow binary "…": not found. Install it with \`mise use -g github:KonghaYao/lightflow@0.1.1\`, put it on PATH, or set the bundle config \`binary\` / LIGHTFLOW_BIN.`（原文，版本号字样是上游 0.9.0 插件自带的旧提示，本次不改上游源码）；daemon 起不来时工具返回 CLI 的 JSON 错误信封（含 field 级 details）。
- 数据目录默认 `~/.lightflow`，可用 `dataDir` 配置或 `LIGHTFLOW_HOME` 改；插件从不自己起 daemon，由 CLI 自动拉起。

## 4. 已知缺口（本期不做，另开分支）

**Workflows 右侧栏面板没有并入。** 事实依据：

- 面板实现在 `lightflow/integrations/dsh-lightflow/src/client.ts`，共 1731 行，注册 `sidebar.right.pane.tab` 与 `conversation.session.header.utilities` 两个插槽，依赖 DSH 服务 `sidebarRightTabs` 和 `sidebarRight`。
- DS Bot 桌面端是自绘前端（`docs/plans/2026-11-21-own-frontend.md`），它的 DSH 兼容桥 `app/ui/src/dsh-client-bridge.js` 只提供 `slots` / `locale` / `connection` / `remote` / `theme` / `layout`，**没有** `sidebarRightTabs` / `sidebarRight`。
- 结果：bundle 的 client 半边在桌面 app 里注入不到服务、静默不激活（不报错、不占位）；宿主工具的 9 个工具、技能、两条同源路由照常可用。
- 移植路径（后续分支）：把面板体（Graph 画布 + 节点 popover + Runs 列表）搬到 `app/ui` 右侧栏（`app/ui/src/slots.js` 已有 `RIGHT_PANE_TAB_SLOT = 'sidebar.right.pane.tab'`），打开/选中逻辑改成 app 自己的 panel 运行时，并过 `ds-bot/test/ui-architecture-guard.test.js`、`composer-slot-guard.test.js` 等守卫。约 1.4k 行 React + 注册逻辑重写。

## 5. 结构事实（阶段 1 调研，保留备查）

### DS-Bot

- 多目录、多 npm 包，**根目录没有 `package.json`**（不是 pnpm/npm workspace）。
- `ds-bot/`：DSH 插件包。`main: plugin.js`、`dsh.bundle.patch: cordis.patch.yml`、`dsh.client.platform: web`、`inject = ['llm','tools','systemPrompt','sessionController','sessions','sessionTitle','workspaceRegistry','connection']`。patch 里 `insert` 挂 `bot` / `web-search-auto`（`ds-bot/web-search` 子入口）/ `web-fetch-auto`。
- 客户端自绘：`scripts/build-client.mjs` 用 esbuild 把 `src/client/` 打成 `client.js`（`window.__ModuleLoader__.load({id:'ds-bot'})`），产物入库。
- 桌面 app：`app/src/profile.mjs` 的 `BUNDLES` + `INSTALL_ANCHOR = ../package.json`；`ds-bot: file:../ds-bot` 是先例。electron-builder 的 `files` 只列 `package.json/src/ui/dist/assets`，生产依赖默认进包，需磁盘读取的走 `asarUnpack`，程序类二进制走 `extraResources`。
- CI：`test.yml` 按路径正则分 lane；`release.yml` 发 npm + 桌面包；`pr-merge-guard.yml` 有 UI 架构守卫。

### Lightflow

- 79 个 tracked 文件 / 1.1 MB。`ts/` 引擎（Bun，24 个测试）。`integrations/dsh-lightflow/` 插件：9 个 `lightflow_*` 工具、`use-lightflow` 技能、`GET /lightflow/summary|graph` 两条同源只读路由、面板；`build/` 入库，构建靠 `../../ts/node_modules/.bin/tsc`。
- 宿主 `inject = ['tools','webServer','skills']`，与 ds-bot 的 inject 无交集冲突（二者是 profile 里并列的 bundle）。

## 6. 验证证据（真实输出）

### DS-Bot（`ds-bot/`，基线 commit 与合并后均跑）

**基线（pristine `dev`，机器空闲）**

- `npm run build` → exit 0（esbuild 产出 `client.js`、`link.js`）
- `npm run lint` → `Found 229 warnings and 0 errors.`（1203 files, 73 ms）
- `npm test` → exit 1；`ℹ tests 10139 / pass 10120 / fail 11 / skipped 8`，360 s

**合并后（`feat/lightflow-merge`，机器空闲）**

- `npm run build` → exit 0
- `node scripts/build-client.mjs --check` → exit 0（`client.js` 与 `src/client` 一致，合并未碰它）
- `npm run lint` → `Found 229 warnings and 0 errors.`（与基线一致）
- `npm test` → exit 1；`ℹ tests 10139 / pass 10120 / fail 11 / skipped 8`，338 s（见 §7）

### Lightflow

- `cd lightflow/ts && bun install --frozen-lockfile` → exit 0（commander 15.1.0 / typescript 7.0.2 / uuid 14.0.3 / yaml 2.9.1）
- `bun test` → exit 0，`24 pass / 0 fail`，109 assertions，6 文件，99 ms
- 重编译插件 `npm run build`（`tsc -p tsconfig.json`）→ exit 0，`git status` 显示 `build/` **零 diff** → 入库产物与源码一致
- 适配器冒烟（stub ctx，不碰用户 `~/.lightflow`）：注册 9 个工具、1 个技能、2 条路由
- 端到端（`LIGHTFLOW_HOME` 指向仓库内临时目录）：用真实 `lightflow 0.5.0` 定义 workflow → 起 run → 列 waiting task → 读 task → complete，全部经并入后的插件工具完成

### 桌面 app

- `npm ci`（app）→ exit 0；`node_modules/@konghaoyao/dsh-lightflow` 解析到 0.9.0 包（`build/`、`cordis.patch.yml`、`skill/`、`locale/` 均在）
- `npm run build`（vite）→ exit 0，`✓ built in 3.30s`
- 未验证：Electron 图形界面里 bundle 实际加载与面板行为（本机不跑 GUI 冒烟），记为已知缺口

## 7. 失败对比表（DS-Bot 单测）

| | 基线 `dev`（机器空闲） | 合并后（首轮，与 app 安装/构建并行） | 合并后（终轮，机器空闲） |
| --- | --- | --- | --- |
| tests | 10139 | 10139 | 10139 |
| pass | 10120 | 10118 | 10120 |
| fail | 11 | 13 | **11** |
| skipped | 8 | 8 | 8 |
| 新增稳定失败 | — | 0 | **0** |

**为什么首轮出现 13 个，以及为什么判定不是回归：**

1. `ds-bot/` 在本次合并中 **零改动**（`git diff --stat` 只涉 `.github/workflows/test.yml`、`NOTICE`、两个 README、`app/` 三个文件）；lightflow 是新增目录，测试互不影响。
2. 首轮新增的两项（api-tokens 外部改写关掉空闲 SSE 流、prev_day 重启跨午夜）在隔离重跑中通过：这两个测试文件一起跑 `tests 54 / pass 54 / fail 0`。
3. 终轮（机器空闲）恢复为 11 个失败；与基线集合只差 **1 项漂移**，且两者同属 `telemetry.test.js` 的 `prev_day` 家族：
   - 本轮失败：`prev_day survives restart across midnight and integrates with real usage.sqlite ledger`
   - 基线失败、本轮通过：`prev_day settlement reports coarse non-private model usage and full turns for full post-consent days only`
   - `test/telemetry.test.js` 单独跑 3 次：`pass 28 / fail 0`，3 次全过。
4. 结论：11 个失败为既有环境敏感项（PTY / 进程锁 / 时区 / `dsh-ptc-runtime` 原生依赖 / 假时钟日期），失败集合随机器负载漂移，**未新增稳定失败**。

基线 11 个失败全部是本机环境问题（PTY / 进程锁 / 时区 / `dsh-ptc-runtime` 原生依赖）：

1. `a live but stalled holder keeps the lock against a real probe, and its death frees it`
2. `a process identity reads the same whatever timezone the machine is in`
3. `an exited holder that remains unreaped as a zombie frees its stale lock`
4. `delivery failure does not commit dedup state and counts toward circuit breaker`
5. `manager Cursor global login and Devin profile login handle isolated env, PTY requirement, and status parsing`
6. `prev_day privacy guards: never backfill pre-consent, reset-day, cross-month, in-flight reset race, or legacy migration`
7. `prev_day settlement reports coarse non-private model usage and full turns for full post-consent days only`
8. `real @deepseek-ai/dsh-ptc-runtime-node: 0-token noop, stateful cursor dedup, and [SCHEDULE REMINDER] wake`
9. `real @deepseek-ai/dsh-ptc-runtime-node: circuit breaker pauses after 3 errors and notifies once`
10. `schedule_script Bot tool enforces real DSH approval contract, fail-closed without approval, ownership isolation, and group targeting`
11. `security: direct host module imports, privacy.js tools/execute fences, and mutating/shell tools are blocked`

## 8. 不可合并项与已定取舍

| 项 | 决定 |
| --- | --- |
| 挂载层 | **app 层**（1A）。不进 ds-bot 包：单包内嵌会让 npm 安装方被迫带 lightflow 包，且要改 `inject`/`exports`/patch |
| 引擎 / 二进制 | **只并入源码 + 外部 CLI 0.5.0**（2A）。不 vendor 分平台二进制；引擎 Bun 专用，不进 Node/Electron 进程 |
| 面板 | **本期不移植**（3A），另开分支（§4） |
| 许可证 | **补 Apache-2.0 + NOTICE**（4A）。版权人 KonghaYao 本次授予；NOTICE 写明源仓库无 LICENSE，不得误读为上游原本就有 |
| 引擎不能变成库 | 结构性不可合并（§3） |
| 9 个工具默认全量暴露 | 接受：插件激活后所有 Bot 都能看到 `lightflow_*` 与 `use-lightflow`，不做开关 |
| CI / release 语义 | `lightflow/.github/workflows/release.yml` 只服务它自己的 tag，在 DS-Bot CI 里不触发；DS-Bot 发版不发布 lightflow 包 |

## 9. 后续（各自独立分支）

1. Workflows 面板移植到 `app/ui` 右侧栏（§4）。
2. 分平台内置 `lightflow` 二进制（CI 加 bun 交叉编译 + `extraResources`），或维持外部安装。
3. 上游跟进：`git subtree pull --prefix=lightflow lightflow main`；冲突只可能出现在 `lightflow/` 内部，`ds-bot/` 不受影响。

## 10. 最终决策与实施结果

### 10.1 采纳的方案（Chief 定案 1A / 2A / 3A / 4A）

> 1A 已被 §11 的 1B 取代；下表保留当时的决策记录。2A / 3A / 4A 仍然有效。

| 编号 | 决定 |
| --- | --- |
| 1A（已取代） | 挂载层走 **app 层**：lightflow 作为并列 bundle 进 `app` 的 `BUNDLES`；`ds-bot` 包的 `inject` / `exports` / `cordis.patch.yml` 零改动 |
| 2A | **只并入源码 + 运行时外部 `lightflow` CLI（0.5.0）**：不 vendor 分平台二进制，不把 Bun 引擎接进 Node/Electron |
| 3A | **本期只落工具 + 技能 + 两条同源路由**：Workflows 面板另开分支 |
| 4A | **补 Apache-2.0 + NOTICE**：版权人 KonghaYao 本次授予，NOTICE 写明源仓库无 LICENSE |

### 10.2 落地内容（分支 `feat/lightflow-merge`，5 个提交）

1. `ad43dd949` — `git subtree add --prefix=lightflow`，并入 `KonghaYao/lightflow@82604fdcb`（tag `v0.5.0`）；merge commit 的第二父保留上游 20 个提交的历史。
2. `ab92020c1` — `lightflow/LICENSE`（Apache-2.0 全文，附录版权行 `Copyright 2026 KonghaYao`）+ `NOTICE` 新段（来源仓库、并入 commit、源仓库无 LICENSE、版权人本次授予）。
3. `71293d8ba` — app 层挂载：`app/package.json` 依赖 `@konghaoyao/dsh-lightflow: file:../lightflow/integrations/dsh-lightflow`、`app/package-lock.json`、`app/src/profile.mjs` 的 `BUNDLES`、`app/electron-builder.yml` 的 `asarUnpack`（`skill/**`）。
4. `c74f21a82` — CI：`test.yml` 新增 `lightflow` lane（`^lightflow/` 或 `NOTICE` 触发；bun 1.4.2 → `bun install --frozen-lockfile` → `bun test` → 重编译插件 → `git diff --exit-code`）并接入 `result` 闸门。
5. `569c1e77e` — `README.md` / `README.zh.md` 的 Lightflow 小节。

未带入：`ts/node_modules/`、`ts/dist/`、`.DS_Store`、`INSTALL_副本.md`、任何 `~/.lightflow` 数据。插件 `integrations/dsh-lightflow/build/` 保留（与 `ds-bot/client.js` 同样是「产物入库 + 改了源码必须重编译」）。

### 10.3 证据（本机实跑）

| 项 | 结果 |
| --- | --- |
| `ds-bot`: `npm run build` | exit 0 |
| `ds-bot`: `node scripts/build-client.mjs --check` | exit 0（`client.js` 与 `src/client` 一致，未被改动） |
| `ds-bot`: `npm run lint` | `Found 229 warnings and 0 errors.`（与基线同） |
| `lightflow/ts`: `bun install --frozen-lockfile` | exit 0 |
| `lightflow/ts`: `bun test` | `24 pass / 0 fail`，109 assertions，6 文件，99 ms |
| 插件重编译 `tsc -p tsconfig.json` | exit 0，`git status` 下 `build/` **零 diff** |
| `app`: `npm ci` | exit 0，`node_modules/@konghaoyao/dsh-lightflow` 解析到 0.9.0 |
| `app`: `npm run build`（vite） | exit 0，`✓ built in 3.30s` |
| 端到端冒烟 | 9 工具 / 2 路由 / 1 技能注册；`LIGHTFLOW_HOME` 指向仓库内临时目录、独立端口：define v1（6 节点）→ run（waiting 2）→ task_list → task_show → task_complete（node succeeded）→ 进度 waiting 1 / succeeded 2。临时 daemon 已停止、数据目录已删除，未触碰用户 `~/.lightflow` |
| 未验证 | Electron 图形界面里的 bundle 实际加载与面板行为（本机不跑 GUI 冒烟） |

### 10.4 失败对比表（DS-Bot 单测，10139 个测试）

| | 基线 `dev`（空闲） | 合并后首轮（与 app 安装/构建并行） | 合并后终轮（空闲） |
| --- | --- | --- | --- |
| pass | 10120 | 10118 | 10120 |
| fail | 11 | 13 | **11** |
| skipped | 8 | 8 | 8 |
| 新增稳定失败 | — | 0 | **0** |

首轮新增两项在隔离重跑中全过（两文件合跑 `54 pass / 0 fail`）；终轮与基线集合只差 1 项漂移，且都在 `telemetry.test.js` 的 `prev_day` 家族（该文件单独跑 3 次：`28 pass / 0 fail`）。`ds-bot/` 零改动是判定依据。基线 11 项为既有环境问题（PTY、进程锁、时区、`dsh-ptc-runtime` 原生依赖、假时钟日期）。

### 10.5 已知缺口

- **Workflows 面板未并入**：`src/client.ts` 1731 行，需要 DSH 的 `sidebarRightTabs` / `sidebarRight` 服务，而桌面端兼容桥（`app/ui/src/dsh-client-bridge.js`）只提供 `slots` / `locale` / `connection` / `remote` / `theme` / `layout`。桌面端因此只有宿主能力（9 工具、技能、2 条路由），面板静默不激活、不报错。移植需另开分支搬到 `app/ui` 右栏（`RIGHT_PANE_TAB_SLOT` 已在），约 1.4k 行并过 UI 架构守卫。
- 外部 `lightflow` CLI 未内置；未安装时工具给出安装提示（含上游 0.9.0 插件自带的旧版本号字样）。
- 分平台二进制分发、引擎测试并入主 CI 之外的更严格矩阵，均未做。

## 11. 追加决定：改走 1B，单 bundle 内嵌（取代 1A）

用户要求「本地 dsbot 包含 lightflow，只有一个 plugin」，因此不再让 profile 挂两个 bundle。

### 11.1 形态

- profile 的 `BUNDLES` 只有 `@deepseek-ai/dsh-base` → `dsbot-engine` → 语音输入 → `ds-bot`；`lightflow/` 不再是 bundle，app 也不再依赖 `@konghaoyao/dsh-lightflow`。
- lightflow 的 host 侧能力复制进 `ds-bot/src/lightflow/`，由 ds-bot 自己的 bundle patch 挂载：
  ```yaml
  - id: lightflow
    name: ds-bot/lightflow
    config:
      binary: ''
      dataDir: ''
  ```
- 入口经 `ds-bot/package.json` 的 `exports["./lightflow"] = "./src/lightflow/index.js"` 暴露，`files` 增 `src/lightflow/`；`inject` 仍是 row 自己的 `['tools','webServer','skills']`，ds-bot 主插件的 inject 不变。
- `lightflow/` 目录保留（源码、上游历史、示例、文档），只作为来源与参考，不再参与运行时挂载。

### 11.2 复制的文件与必要的三处偏差

从 `lightflow/integrations/dsh-lightflow/build/` 逐字节复制，目标保持「包的根」对应 `ds-bot/src/lightflow/`：

```
ds-bot/src/lightflow/index.js          ← build/index.js
ds-bot/src/lightflow/lib/*.js          ← build/lib/*.js
ds-bot/src/lightflow/skill/use-lightflow/**  ← skill/use-lightflow/**
```

必要偏差（否则在 ds-bot 里跑不起来或被 lint 拦下），其余字节一致：

1. `lib/skill.js`：`SKILL_DIR` 由 `join(HERE, '..', '..', 'skill', …)` 改为 `join(HERE, '..', 'skill', …)`。原来 `lib` 之上有 `build/` 一层，现在直接是 `src/lightflow/`。
2. `index.js` 与 `lib/graph.js`：`catch (_invalidUrl)` / `catch (_unknownRun)` 改成可选 catch 绑定 `catch {}`；ds-bot 的 oxlint 把未使用的 catch 形参当 error（lightflow 自己的 lint 没这条）。
3. 无其它改动：`build/client.js`（面板）、`locale/`、`icon.svg` 未复制——面板本期不做（3A），也不再有 client bundle 需要加载。

### 11.3 app 侧

- `app/src/profile.mjs`：`BUNDLES` 去掉 `'@konghaoyao/dsh-lightflow'`，注释改为「ds-bot 的 bundle patch 顺带挂载 lightflow」。
- `app/package.json` / `app/package-lock.json`：删除 `@konghaoyao/dsh-lightflow` 依赖。
- `app/electron-builder.yml`：技能解包路径改为 `node_modules/ds-bot/src/lightflow/skill/**`。

### 11.4 证据（本机实跑）

| 项 | 结果 |
| --- | --- |
| `ds-bot`: `npm run build` | exit 0 |
| `ds-bot`: `npm run lint` | `Found 229 warnings and 0 errors.`（1209 文件） |
| `ds-bot`: `npm test` | `tests 10142 / pass 10122 / fail 12 / skipped 8`（10139 旧测试 + 新增 3 个） |
| 失败集合 | 基线 11 项 + `prev_day survives restart across midnight …`；该文件隔离重跑 `28 pass / 0 fail`，属既有负载敏感 flake，无新增稳定失败 |
| 新回归测试 `ds-bot/test/lightflow-plugin.test.js` | 3 pass / 0 fail：9 个工具 + 2 条路由 + `use-lightflow` 技能；`SKILL_PATH` 存在；没有 skills 服务的宿主也能挂上工具 |
| `npm pack --dry-run` | 355 个文件，其中 `src/lightflow/` 13 个（入口 + 4 个 lib + 8 个 skill 文件） |
| 单包冒烟（`import('ds-bot/lightflow')`，从 app 的 `node_modules/ds-bot` 解析） | name/inject 正确，9 工具 / 2 路由 / skill 注册；真实 CLI（隔离 `LIGHTFLOW_HOME` + 端口 18790）：define v1 → run → task_list → task_show → complete → run `succeeded`；临时 daemon 已停、目录已删 |
| `app`: `npm ci` | exit 0，`node_modules/@konghaoyao` 不再存在 |
| `app`: `npm run build` | exit 0，`✓ built in 737ms` |

### 11.5 维护方式

lightflow 上游更新后，重新同步到 ds-bot：

```sh
git subtree pull --prefix=lightflow lightflow main
cd lightflow/ts && bun install --frozen-lockfile
cd ../integrations/dsh-lightflow && npm run build
cp build/index.js ../../ds-bot/src/lightflow/index.js
cp build/lib/*.js ../../ds-bot/src/lightflow/lib/
cp -R skill/. ../../ds-bot/src/lightflow/skill/
# 然后重新应用 §11.2 的三处偏差，并跑 ds-bot 的 build / lint / lightflow-plugin 测试
```

面板（Workflows）仍按 3A 未做：桌面端需要 `sidebarRightTabs` / `sidebarRight` 服务，另开分支移植到 `app/ui` 右栏。
