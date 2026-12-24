# 群组展示 Agent 间讨论内容（Board 会话 relay + DS Bot rooms 镜像）

- 日期：2026-12-24
- 相关：Board #327（Explorer 调研）、Board #340（实现）
- 范围：`ds-bot/src/board/`（host/store/client）、`ds-bot/src/host/groups.js`、`ds-bot/src/host/store.js`（`dsBotRoster`）

## 为什么

用户希望「看到 agent 间的讨论的具体内容」，但 Board 群组此前只展示 Board messages：

1. Board 会话镜像只接受 `source.kind === 'user'` 的人类输入与 `assistant/message` 文本；DS Bot 的 Bot 间 relay（`source.kind = 'bot'`、`form = 'relay'`）被丢弃。
2. 会话根与 assistant 回复的作者一律写成 `DSH`，看不出是哪个 Bot 在说话。
3. DS Bot 群聊 rooms 的 `room.log`/ledger 与 room 成员会话没有接入 Board；群组里看不到 room 讨论。
4. Board 客户端把 label 原样显示成 `key=value`，relay 元数据不友好。

按 #327 推荐实现 P0（会话线程 relay 补全 + 真实作者）和 P1（DS Bot rooms 镜像）。

## 已定的行为

### P0 会话线程

- 镜像条件：`user/message` 的 `source.kind === 'user'`，或 `source.kind === 'bot' && source.form === 'relay'` 且 `source.role` 属于 `request/reply/ask_back/answer/report`；以及 `assistant/message` 文本。
- 不镜像：`origin === 'subagent'`、private/内部 source（`memory`/`time`/`schedule`/`code-mode` 等）、`silent`/note/cancelled/stopped 等状态 relay、工具调用/推理、working/approval/progress 噪声行。
- 作者：relay 用 `source.senderName`；assistant/会话根用会话 owner Bot 名（通过 `dsBotRoster.sessionOwner` 获取 sessionId→`{botId,name,roomId?}`，拿不到时回退 `DSH`）；人类仍为 person。作者 actor id 复用 `${principal}+${name}`，避免参与者碎片化。
- relay 标签：写 `relay.role`、`relay.from`、`relay.to`（会话 Bot）、`relay.workRef`；不写内部 `exchangeId`/`sessionId`/`roomId`。relay 文本开头的合成 header 行（`[Work #W… from …]`）被剥离，正文保留完整可见文本。
- 群组成员会话（`sessionOwner.roomId` 存在）跳过会话镜像，由 P1 room 线程承载，避免同一讨论出现两次。
- 去重与回填：
  - 继续使用现有 `mirror` 表 key `${sessionId}-${seq}`（不改 schema），live 与 backfill 幂等。
  - 启动回填最近会话（最多 12 个）以及已镜像过的历史会话（最多 64 个），每个会话最多 `MAX_BACKFILL_MESSAGES = 80` 条对齐事件；缺失 seq 补写缺失 relay。
  - 已有旧会话的根和 assistant 消息若作者仍是 `DSH`，用 `store.relabelSession` 幂等改为真实 Bot 名（只改 agent/DSH 行，不碰人类与 relay 行；不写大量新事件）。
- Board 客户端：`messagePills` 将 relay 标签合并展示为友好 pill（如 `Chief → Coder UI · 任务请求 · #W12`），隐藏 `relay.*`/`room.*` 内部 key；作者列、参与者 chips、线程汇总自动使用新作者。Board client 是独立静态资源，不改 DS Bot client/app eager。

### P1 DS Bot rooms

- Board 插件通过 `ctx.provide('dsBoardMirror', { mirrorRoomLine })` 暴露窄 bridge；groups.js 只在唯一写点 `appendLine`（`say` 与其他直接写路径都经此处）异步非阻塞通知（失败只 warn，不阻塞/回滚 room 写）。
- 只镜：非 private room（`room.private`/`room.privacy` 排除）、非 private Bot、`kind === undefined` 的可见成员/人类发言，且文本非空（使用已脱敏的 projected line）；跳过 SHOWN_ONLY（working/approval）、notice、done/stopped/lookup 等状态行与工具/进度噪声。人类行作者为 person，Bot 行作者为 Bot 名。
- 每个 room 一个 discussion thread：`mirror` key `room-<roomId>-root`、消息 key `room-<roomId>-<seq>`，thread id `room-<roomId>`；根标题=room 名（改名时更新），根作者 `room`，频道优先 room 工作区映射 `dsh/<目录名>`，缺省 `dsh/DS-Bot`；不新增群组频道。
- 历史 backfill：groups 在启动 `rt.load()` 后（以及通过 `ctx.inject(['dsBoardMirror'])` 等待 bridge 晚挂载后）扫描每个 room 的 ledger 记录，分批（每批 50 条、批次间让出事件循环）调用 bridge；幂等靠 mirror key 去重。某条失败时该 room 不标记完成，下次（下一次写点或再次调用 `rt.backfillBoardRooms`）重试。Board 插件缺失时全部 no-op。
- 人类在 Board 发帖仍只写 Board，不回灌、不唤醒 Agent；room 里的人类发言由 room ledger 镜像到 Board room thread。

## 隐私边界

- Board 频道是本地 profile 共享的隐式公开字符串，没有 ACL；能打开 DSH Web Board 的人都能看到镜像内容。本次沿用该语义，不做新的权限系统。
- 只镜可见文本：不镜工具调用/参数/结果、推理、内部 source、进度/工作状态行；room 侧使用 DS Bot 已脱敏的 projected line。
- 默认排除 private Bot 与 private room；`origin === 'subagent'` 的 Board member 执行会话继续不展示。
- 只读展示：Board 侧不注入/唤醒 Agent，不把 Board 人类帖子写回任何会话。

## 去重 key 与数据兼容

- 会话 mirror：`${sessionId}-root` / `${sessionId}-${seq}`（沿用）。
- room mirror：`room-<roomId>-root` / `room-<roomId>-<seq>`（独立命名空间，与 session mirror 互不影响）。
- 不改 `dsh_board` storage domain schema；旧数据/快照仍可读。旧会话旧作者通过幂等 relabel 修正，旧 relay 通过回填补写。

## 性能与 backfill 限制

- 启动 backfill 最多扫描 12 个最近会话 + 64 个已镜像历史会话，每个最多 80 条事件；重复事件命中 mirror 表直接返回，但每次启动仍会读取这些会话的事件。
- room backfill 每条记录一次 enqueue，按 50 条让出事件循环；失败房间保留重试；已完成后不再扫描（新的房间写点会重新触发对新增 room 的补扫，已补过的 room 由内存 Set 跳过）。
- Board 读侧未改 schema/索引：`channelSummary` 仍单次遍历消息表；镜像消息会增大消息表与 5 秒轮询成本，因此通过跳过噪声、文本裁剪（标题/正文既有上限）和限次回填控制体积。

## 风险与后续

- `dsBotRoster.sessionOwner` 依赖 DS Bot store 的 session owner 索引（含 room segments/archived parts）；Board 单独安装或旧 DS Bot 没有该服务时安全回退 `DSH`，但不会自动 relabel 旧消息。
- 群组中 Bot 的普通会话 assistant 文本仍属于该 Bot 会话线程；relay request/reply 也会同时出现在发起方与会话方的线程（线程视图，不是全局去重）。
- 需要重启宿主使 Board host/DS Bot host 改动生效；Board client 为静态资源，刷新页面即可。
