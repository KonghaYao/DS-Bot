# 构建与分发自包含：内置 Board

- 日期：2026-12-24
- 相关：Board #246（构建分发自包含）

## 为什么

DS Bot 的主提示词把多阶段工作交给 DSH Board，任务链 Side App 读取 `/api/rs-board.read`，桌面应用前端也通过第三方 `dsh.client` 机制显示 Board 面板。但 Board 的宿主与浏览器插件一直以独立包 `dsh-rs-board` 维护在外部 rs-board 仓库（lightflow 的 `rs-board` 目录），需要单独 `npm pack`、在 profile 的插件管理器里安装并启用；`ds-bot` npm 包、Docker 镜像与桌面应用安装包都不包含它，分发后还要额外装一个外部插件。Lightflow 宿主插件与 Quest 模式此前已经并入 `ds-bot`，Board 是剩下的最后一个外部插件。

## 已定的行为

- `ds-bot/src/board/` 保存 `dsh-rs-board` 0.3.0 的宿主插件（`index.js`、`domain.js`、`native.js`、`snapshot.js`）、已构建的浏览器 `client.js`、嵌套的 `package.json`（声明 `dsh.client` 与 `./client` 导出）、`scripts/import-legacy-snapshot.mjs`、README/CHANGELOG 与上游 LICENSE/NOTICE。
- `ds-bot/cordis.patch.yml` 以相对路径条目 `./src/board/index.js`（id `rs-board`）挂载宿主插件。DSH 把相对路径解析为包内文件 URL；嵌套 `package.json` 使 DSH Web 的 `client-modules` 与桌面应用的 UI 插件发现都把该目录识别为独立的 `dsh-rs-board` 客户端包，无需另装插件。
- `ds-bot/package.json` 的 `files` 包含 `src/board/`，因此 `npm pack`（Docker 构建）、`dsh plugin add ds-bot` 与桌面应用的 `file:../ds-bot` 依赖都携带 Board；不需要任何外部构建步骤。
- 桌面应用 `app/electron-builder.yml` 把 `node_modules/ds-bot/src/board/**` 解包，供 UI 插件路由与文件读取使用；`app/src/profile.mjs` 把 `dsh-rs-board` 列入已停用 bundle，`claimBundles` 会从旧 profile 的 bundle 列表移除它，启动时的 shadow 检查会提示移除旧包，但保留 `$DSH_HOME/storages/dsh_board` 中的数据。
- Board 的行为、工具名、`dsh_board` storage domain、数据路径与 0.3.0 保持一致；`NOTICE` 记录来源与 Apache-2.0 归属。

## 不做什么

- 不改外部 `lightflow` / `rs-board` 仓库；上游更新通过重新复制 `plugins/dsh-board` 进行。
- 不把 Board 数据打包进任何分发产物：数据仍属于用户 `$DSH_HOME/storages/dsh_board`。
- 不内置 Lightflow CLI 二进制：它是 Bun 专用的外部可执行文件，仍按 README 单独安装（`mise`、release 二进制或 `LIGHTFLOW_BIN`）。本次“自包含”限定为 DSH 插件与构建产物的自包含，不是去掉所有外部运行时程序。
- 不自动合并或删除 DSH Web 等其他 profile 中单独安装的 `dsh-rs-board`：文档要求在升级后手动移除该插件。

## 已知限制

- 同一个 profile 同时启用外部 `dsh-rs-board` bundle 与内置副本会重复注册 Board 路由、工具和 storage domain；桌面应用自动停用旧 bundle，其他 profile 需要按文档移除。
- 上游 `dsh-rs-board` 后续版本不会自动进入 `ds-bot`，需要人工同步 `src/board/` 与 `NOTICE`。

## 变更

- 2026-12-24：并入 `dsh-rs-board` 0.3.0，ds-bot 包、桌面应用与 Docker 构建自带 Board（Board #246）。
