# Mothership 分支维护记录

## 1. 分支定位

`mothership` 面向 Mothership 云端 DSH 工作台，独立维护 DS Bot 插件。优先保证工作台稳定、已有会话可用，并保留 Lightflow 和对话地图等定制能力。

## 2. 上游跟踪状态

| 项目 | 当前状态 |
|---|---|
| 上游仓库 | [Fei-Craft/DS-Bot](https://github.com/Fei-Craft/DS-Bot) |
| Fork 仓库 | [KonghaYao/DS-Bot](https://github.com/KonghaYao/DS-Bot) |
| 维护分支 | `mothership` |
| 上游基线 | [`cf2a01917`](https://github.com/Fei-Craft/DS-Bot/commit/cf2a0191728b82b65455e8201655d9dbe00c1058)，上游 `dev` 的开发提交 |
| Mothership 分支起点 | Fork 的 [`dev@fcb2462a1`](https://github.com/KonghaYao/DS-Bot/commit/fcb2462a14a6a1ff00a9c914aab0da19132d4e7e)，已包含 Lightflow 定制 |
| 最近完整评估版本 | [`v0.4.12`](https://github.com/Fei-Craft/DS-Bot/releases/tag/v0.4.12) |
| DSH 兼容版本 | `0.2.2-rc.5` |
| 最近评估日期 | 2026-12-16 |

上游基线位于 `v0.4.9` 与 `v0.4.10` 之间。各版本的评估结论见第 5 节，具体修复的移植进度见第 6 节。

**安装包编号与上游基线分开记录。** 例如，`0.4.10-mothership.4` 是 Mothership 构建编号，代码仍基于 `cf2a01917`，仅从后续的 `v0.4.10` 变更中选取了 #3676。

## 3. 上游跟踪策略

### 3.1 基本原则

- 从 `mothership` 开发，固定上游基线。以正式稳定版为评估节点，紧急问题随时评估。
- 仅按需移植影响工作台的 Bugfix，暂不跟踪新功能。跳过自动同步和整版合并，避免直接合入上游或 Fork 的 `dev`、`main`。
- 保留 Mothership 和 Lightflow 定制。若修复依赖新功能或大规模重构，先单独评估风险和成本。

### 3.2 修复优先级

| 优先级 | 类型 | 处理策略 |
|---|---|---|
| P0 | 安全漏洞、数据损坏、浏览器崩溃、服务不可用 | 立即评估 |
| P1 | 消息丢失、重复执行、异常 Token 消耗、会话失效 | 优先合入 |
| P2 | 性能问题、交互异常、兼容性问题 | 按实际需求合入 |
| P3 | 样式调整、文案优化、非目标平台问题 | 默认跳过 |

### 3.3 同步流程

1. 从最近连续完成评估的版本往后，逐版核对发布说明和完整提交差异。只评估了部分改动时，不登记该版本，也不推进第 2 节的评估进度。
2. 对照上游基线和第 6 节，排除已包含或已移植的修复。
3. 确认问题是否影响工作台，尽量在隔离环境中用回归测试复现。
4. 用 `git cherry-pick -x` 或最小化移植引入修复，保留对应测试。
5. 按 [AGENTS.md](./AGENTS.md) 验证构建、回归测试和 DSH 插件安装。涉及热重载时，验证重装后原会话能直接列出和创建助手。
6. 每项修复独立提交，在提交说明中记录上游 PR 和提交 SHA，便于追溯或回退。
7. 更新跟踪状态、修复记录及评估结论。基线或完整评估版本变化时，同步更新 [中文 README](./README.zh.md) 和 [英文 README](./README.md)。

### 3.4 何时重新评估基线

- 当前基线无法兼容目标 DSH 版本。
- 关键修复严重依赖上游架构变更。
- 单独移植的累计成本超过整体升级成本。
- 当前架构存在难以局部解决的稳定性或安全问题。

## 4. 本地修复记录

| 日期 | 本地提交 | 修复内容 |
|---|---|---|
| 2026-12-16 | `78586d23c` | 由工作台管理页面标题，避免反复改写标题导致浏览器崩溃 |
| 2026-12-16 | `1d746c078` | 阻止已卸载实例重新注册工具，恢复原会话列出和创建助手的能力 |

## 5. 版本评估记录

仅登记已完整评估的版本，每个版本一行。没有值得移植的修复时，结论写「无需移植」。

| 上游版本 | 评估日期 | 检查范围 | 评估结论 |
|---|---|---|---|
| [v0.4.10](https://github.com/Fei-Craft/DS-Bot/releases/tag/v0.4.10) | 2026-12-16 | [从基线起 60 个提交](https://github.com/Fei-Craft/DS-Bot/compare/cf2a0191728b82b65455e8201655d9dbe00c1058...v0.4.10) | 仅移植定时任务误唤醒修复 #3676。 |
| [v0.4.11](https://github.com/Fei-Craft/DS-Bot/releases/tag/v0.4.11) | 2026-12-16 | [自 v0.4.10 起 49 个提交](https://github.com/Fei-Craft/DS-Bot/compare/v0.4.10...v0.4.11) | 优先考虑图片读取、任务计时和 `[PASS]` 过滤。按需考虑本地 CLI 打断和自动学习的消息来源判断。 |
| [v0.4.12](https://github.com/Fei-Craft/DS-Bot/releases/tag/v0.4.12) | 2026-12-16 | [自 v0.4.11 起 11 个提交](https://github.com/Fei-Craft/DS-Bot/compare/v0.4.11...v0.4.12) | 仅 #3764 值得移植，涉及群聊历史消息重复执行和附件恢复。 |

## 6. 上游修复跟踪记录

「已合并」记录本地提交。「待评估」记录移植前还需确认的事项。确定不移植后移除该条记录。

| 上游版本 | 上游 PR | 修复内容 | 状态 | 本地提交或待确认事项 |
|---|---|---|---|---|
| v0.4.10 | [#3676](https://github.com/Fei-Craft/DS-Bot/pull/3676) | 防止定时任务变更通知误唤醒模型、显示虚假启动消息 | 已合并 | [`272e2486a`](https://github.com/KonghaYao/DS-Bot/commit/272e2486a9306f7d3b02c6fc98489436f28605fe) |
| v0.4.11 | [#3722](https://github.com/Fei-Craft/DS-Bot/pull/3722) | 修复消息出队后、写入历史前图片无法读取的问题 | 待评估 | 确认仅移植插件端图片查找逻辑即可解决工作台问题 |
| v0.4.11 | [#3714](https://github.com/Fei-Craft/DS-Bot/pull/3714) | 助手读到追加消息后才重置任务计时 | 待评估 | 在工作台验证排队和已读两种状态下的计时 |
| v0.4.11 | [#3718](https://github.com/Fei-Craft/DS-Bot/pull/3718) | 隐藏内部 `[PASS]` 标记 | 待评估 | 与 #3714 一起验证实时聊天，确保正常答复和附件仍可见 |
| v0.4.11 | [#3712](https://github.com/Fei-Craft/DS-Bot/pull/3712) + [#3733](https://github.com/Fei-Craft/DS-Bot/pull/3733) | 让本地 CLI 助手及时响应追加指令 | 待评估 | 确认 ACP、Claude、Codex 的使用需求，两项配套移植 |
| v0.4.11 | [#3723](https://github.com/Fei-Craft/DS-Bot/pull/3723) | 避免将外部消息当作用户本人的学习依据 | 待评估 | 单独提取消息来源判断后重新验证 |
| v0.4.12 | [#3764](https://github.com/Fei-Craft/DS-Bot/pull/3764) | 防止重启后重复执行群聊任务，恢复图片和附件 | 待评估 | 排查并发回归测试中图片消息顺序偶发异常 |
