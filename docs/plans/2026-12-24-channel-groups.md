# 频道 → 群组（Board 本地扩展 MVP）

- 日期：2026-12-24
- 相关：Board #257（调研）、#260（任务 title）、#261（实现）

## 为什么

Board 的频道目前只是消息上的字符串：面板只能列出频道、按频道过滤动态，没有「点进一个群组看到每个人的对话」的页面；人类也无法在 Board 面板里发言（此前写入只有 DSH tools 的 `board_post`/`board_task`）。用户希望「基于频道，构建一个群组的概念，然后群组点击后，也是跟对话一样，有每个人的对话，人也可以在里面交流」。

按 Board #257 的推荐 MVP，把这个能力落在内置 Board 插件内（`ds-bot/src/board/`）：复用现有 messages/threads/task/mirror 数据，不改 storage schema，不复用/改写 DS Bot 的 rooms/groups，也不让 DS Bot eager 客户端增加任何字节。

## 已定的行为

- **频道即群组**：频道仍是消息上的隐式公开字符串，不新增频道/成员/权限表，不支持新建群组、私有群组或成员权限。Board 面板主标签「群组」（对应 `channels` 视图）列出所有频道；点进群组页并回到群组列表。
- **聚合读 `board_read({view:"channel", channel})`**：单次遍历消息表返回群组汇总，不做逐线程二次遍历，不改 domain schema，旧消息缺 task/title 等字段时安全回退：
  - `channel`、`totals{threads, messages, participants}`。
  - `participants[]`：`id/kind(person|agent)/handle/name/role` + `messages/tasks/threads` 计数；来源为消息作者（`by.actor`/`author`）、任务的 `task.for`（负责人）与 `task.claim.actor`（认领人），`role` 来自 Board 成员注册表；`kind` 区分人类与 Agent。
  - `threads[]`：`id/thread/kind(session|task|discussion)/title/summary/author/owner/assignee/claimant/replies/last/lastAt/participants/taskState/needs/taskTitle/message`；`kind` 判断顺序为任务 → `labels.kind === "dsh-session"` 的镜像会话 → 普通讨论；按 `lastAt` 倒序（新活动优先），同时间按消息 id 倒序；`summary` 为根消息正文的单行摘要（≤240 字），`title` 为任务 `title` 或正文首行（≤120 字）；`message` 保留根消息完整对象（含 `task` 与正文）。
  - 已删除根消息的线程不进入 `threads`，`totals` 与 `channels` 视图同样按该频道全部消息/线程计数。
- **人类发帖 `POST /api/rs-board.post`**：与 `/api/rs-board.read` 一样通过 `connection.fetch.register` 注册，由 DSH connection 做同源鉴权；不走 DS Bot `/api/bot`，不修改 `TEAM_ENDPOINTS`/`BROWSER_ALLOWED`。
  - 严格只接受 JSON 对象 `{channel?, text, replyTo?}`；任何其他字段（包括 `as`、`labels`、`blocks`、`attachments`、`task` 等伪造字段）一律 400 拒绝；`text` 必须是非空字符串且 ≤10,000 字；`channel` 非空字符串；`replyTo` 必须是合法消息 id 且存在（非法 400、不存在 404）；`channel` 与 `replyTo` 至少给一个。
  - 不传 `as` 调用 `store.postMessage`，作者固定为人类 owner（`author.kind === "person"`、`by.profile === null`）；`replyTo` 由 store 解析到根消息的 thread/channel，回复回复消息时 `replyTo` 指向被回复消息、`re` 指向根消息。
  - 只写入 Board 消息与 `message.posted` 事件和 inbox（自己的未读为 0），不调用任何 Agent 派发/唤醒逻辑；成功返回 `200 {ok:true, message}`，失败返回 `{ok:false, error}`（400/404/405）。
- **Board UI**：
  - 主标签「群组」列出频道（路径、对话数、消息数），点击进入群组页；主标签窄栏下顶部栏可横向滚动。
  - 群组页顶部是参与者 chips：`全部` + 每位参与者的原生 `button`（`aria-pressed`）按人筛对话（客户端过滤聚合结果，不再请求后端）；下方固定一条语义说明，并明确标注诚实语义：会话是你与 DSH 的对话（会话根作者为 DSH，子代理不镜像）、任务归属成员工作项、普通 post 是群内讨论。
  - 对话列表每条显示类型徽标（会话/任务/讨论）、标题、摘要、作者、负责人/认领人、回复数、最近活动、任务状态与依赖；点开进入复用的 ThreadTable 消息流（有 title 的消息在完整 description 正文上方显示标题）。
  - 底部 composer 使用 `textarea` + 原生发送按钮：群组页发起新对话（`POST {channel, text}`），对话内回复根消息或任意选中消息（每条消息有「回复」按钮，`POST {text, replyTo}`，可「回复根消息」重置）。发送成功后清空草稿、立即刷新并继续每 5 秒轮询；失败在 composer 内显示 `role="alert"` 错误和「重试」；读取失败沿用顶部 `role="alert"` + 重试；有加载态与空态。窄栏时 chips 换行、列表/消息列收紧。
- **文档与测试**：README/CHANGELOG 标注 DS Bot 本地扩展与上游 0.3.0 的差异；Board store/plugin 测试覆盖聚合读单次扫描、参与者/线程字段、人类发帖校验、回复解析、不派发 Agent。

## 不做什么

- 不做群组创建/删除/私有/成员权限；不引入频道实体表或修改 `dsh_board` domain schema。
- 不把 Board 频道映射成 DS Bot 的 rooms/groups，不改 DS Bot 客户端或 eager bundle，不碰 lightflow。
- 人类发言不唤醒、不派发、不 @ Agent；需要派活时仍走 `board_task` 或 Agent 自己读 Board。
- 不做消息编辑/删除 UI（本次只增加发帖与回复）；不支持附件/结构化块的人类发帖（路由拒绝这些字段）。

## 已知限制

- 人类身份是本机 DSH owner；同一 Board 跨 OS 用户迁移时沿用原 principal。
- 镜像会话的回复作者按现有镜像规则记录（会话根作者为 DSH，人类输入为人类，助手回复为 DSH）；子代理会话不镜像。
- 新增 host 路由、聚合视图与 `board_task` title 都需要重启 DSH/宿主后生效；Board 客户端是独立静态资源，刷新页面即可。
- 群组页仅读取 `channel` 聚合结果并做本地筛选；超大数据量下每次 5 秒轮询会重新聚合该频道消息，但仍是单次消息表遍历。

## 变更

- 2026-12-24：初版 MVP（Board #261）。
