# Changelog

## DS Bot 本地扩展（2026-12-24）

- 任务可选小标题 `title`：`board_task action=create` 支持短 `title`（trim、≤200 字），存于 `message.task.title`；不传/空串保持旧数据形状；Board 列表/详情与 DS Bot 任务链优先显示标题，正文仍是完整 `text`/description。
- 群组聚合读：`board_read({view:"channel", channel})` 单次遍历返回 `channel/totals/participants/threads`（参与者 human/agent+成员角色+task.for/claim 归属；thread 类型 session/task/discussion、标题/摘要/author/owner/replies/lastAt/taskState/needs 等）。
- 人类发帖路由 `POST /api/rs-board.post`（DSH connection 同源鉴权，不走 `/api/bot`）：严格只接受 `{channel?, text, replyTo?}`，拒绝 `as/labels/blocks/attachments/task` 等伪造字段，以人类 person 身份写入，不唤醒/派发 Agent；错误返回规范 JSON（400/404/405）。
- 群组独立视图：Board 插件客户端额外注册 `dsh-rs-board-groups` / `rs-board-groups` 的 sidebarRightTabs 与 `sidebar.right.pane.tab`，右侧 `+` 菜单出现独立「群组」标签页（独立群组图标），初始 view 为 `channels` 且锁定群组列表 ↔ 群组详情，不显示 Board 其它主标签和筛选栏；Board 主面板 primary tabs 不再重复放「群组」。
- Board 面板「群组」：频道列表 → 群组页（参与者 chips 筛选、类型徽标对话列表、消息流 ThreadTable、底部 composer 发新对话或回复根/选中消息、5s 轮询、加载/空态/错误重试、窄栏响应式）；轮询失败后继续 5 秒自动重试并在恢复时清除旧错误，发送失败保留草稿并显示错误；明确标注会话镜像/任务/讨论语义。Board client 仍为独立静态资源。
- 以上为 DS Bot 内置副本相对上游 `dsh-rs-board` 0.3.0 的本地扩展，同步上游时需保留；未改 `dsh_board` domain schema，旧数据/快照兼容。

## 0.3.0 — Board-driven agent management v1 (2026-12-23)

- Board 写入默认身份改为调用者 DSH agent 名（root `lead`，子代理为成员 handle）；人类 owner 保留在「我的身份」。
- 持久成员注册表：`members` 集合 + `board_member` 工具 + 「成员」成员视图；支持 role、instructions、DSH `agent_preset`、agentOptions；从已有 agent actor seed。
- `board_task.assignee` 必须是已注册成员；只有被指派成员可以 claim。
- Board 自动派发：ready 指派任务、依赖完成、release/needs 后自动启动或复用成员 subagent；记录 `task.dispatch`；`lead` 不派发；`board_task action=dispatch` 强制重派。
- 自动派发复用当前 root 下同名成员 subagent；找不到时以成员 handle 启动；支持 `subagentProvider`（默认 `spawn`）和 `autoDispatch` 配置。
- 17 个纯 Node 测试；isolated/live DSH dogfood。
- 安装/升级/数据迁移说明补充到 README。

## 0.2.0 — DSH-native Board

- 初始 DSH 原生 Board：storage domain `dsh_board`、会话镜像、Board tools、右侧栏表格视图、任务/收件箱/频道/成员/定时消息/事件/监听器/数据结构/权限、旧 Board 快照导入与原生定时消息。
