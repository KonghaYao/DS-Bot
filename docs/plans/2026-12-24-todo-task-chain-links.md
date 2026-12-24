# 待办 × 任务链视图融合

- 日期：2026-12-24
- 相关：#247

## 为什么

Thread map 里的待办（AI/手动 follow-up 以及群聊共享待办）回答的是「这段对话还欠什么」，右侧任务链面板回答的是「这条任务链走到哪了」。同一件工作经常同时出现在两处，但此前两边互不相干：待办无法指明它属于哪个 Board task，任务链也看不到一个 task 下面还挂着哪些待办。

## 已定的行为

- 关联关系保存在 Thread map 的待办条目上：`boardTaskId` 为空或合法 Board 任务 id；Thread map 的读取、合并（`mergeTodos`）、AI 分析、手动增删改与群待办同步都会保留它，撤销或删除待办时一起消失。
- 在 Thread map 的 To-dos 页，每条待办有一个「Link Board task」入口；点开后在待办下方内联展开 Board 任务选择区，可按 id/标题筛选、选择或取消关联，不弹窗、不用原生下拉框。已关联的待办在元信息行显示 `#taskId` 标签，点击可更换或取消关联。
- 任务链面板读取带 `boardTaskId` 的待办，按所属 task 展示：任务行显示待办数量标记，展开任务详情后在「Linked to-dos」列出该 task 的待办（未完成在前，已完成在后），可直接勾选/取消勾选；勾选复用 `chat-map-todo` 的 `toggle`，群聊共享待办会同步回 `room.todos`。
- 宿主新增只读 channel 路由 `chat-map-board-todos`，返回所有已知 Bot/群聊中已关联待办及其来源（`scopeId` / `scopeKind` / `scopeName`）。它只读、不写盘，不进入 `BROWSER_ALLOWED`，避免配对浏览器跨会话读取私聊待办。群 vault 未解锁时跳过该群的待办。
- Thread map 待办侧通过 `chat-map-todo` 的 `set-board-task` 动作写关联（`boardTaskId: null` 或空串为取消关联）；Board 任务列表直接读 Board 插件的 `api/rs-board.read` 只读路由，不修改 Board 插件。

## 不做什么

- 不把 `boardTaskId` 写进群聊 `room.todos` 记录；群共享待办的关联随 Thread map 存储保存，群待办本身被删除/清空时关联自然失效。
- 不在 Thread map 里创建或修改 Board task，也不在任务链里删除/新增 Thread map 待办。
- 不把 Board task 关联暴露给 `group_todo` 工具或群详情；配对浏览器仍不可修改 Thread map 待办。
- 不显示已删除任务上的孤立关联；Host 返回全部关联，客户端只渲染当前任务链里存在的 task。

## 已知限制

- 群 vault 锁定时任务链暂时看不到该群的关联待办；解锁后会恢复。
- 任务链只读取 Thread map 已持久化的待办；尚未落盘的启发式待办需先在 Thread map 中关联一次才会出现。

## 变更

- 2026-12-24：初版。
