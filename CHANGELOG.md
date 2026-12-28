# Changelog

All notable changes to `dsh-windows-superagent` (formerly `dsh-superagent`) are recorded here.
This is a research prototype; entries describe user-visible behaviour, not a stability promise.

## 0.4.1 — 2026-12-28（DSH 0.4.0-alpha.1）

**看板并入 `dsh-windows-superagent` 单包：安装一个插件，同时提供 Superagent 与看板。** 本版本以 v0.4.0 为基线，包含 v0.4.0 的全部内容；GitHub Release 资产为 `dsh-windows-superagent-0.4.1.tgz`，`engines.dsh` 仍为 `^0.4.0-alpha.1`，peer 依赖不变。

- **单包双入口** — 看板的 host 路由（`/superagent-board/*`）与 client 注册并入 `dsh-windows-superagent` 的同一个 bundle 和同一个 loader；不再需要单独安装 `dsh-windows-superagent-board`。侧栏保留 `Superagent` 与 `看板` 两个独立入口；「开始」页右栏的看板 guide 卡片、右侧看板页签、iframe 与 API 均保留。看板默认开启，随插件启动。
- **包内看板资产** — 新增 `assets/board/{index.html,app.js,tokens.css}`，`package.json` 的 `files` 加入 `assets/board`，发布包共 46 个文件。
- **从 v0.4.0 可直接升级** — 在 profile 里将 `dsh-windows-superagent` 升到 0.4.1 即可，配置与数据目录不变，重启 DeepSeek Harness 后生效。**如果此前另外安装过旧 `dsh-windows-superagent-board`，请先移除旧包并删除 profile 里手写的 `- id: superagent-board` 插件行**，再安装/升级本版本，避免与内置看板重复注册路由和入口。
- **旧接口差异** — 看板 `/superagent-board/team/action` 仅支持 `update` / `remove`（网页只使用这两个动作）；`/work.json` 保留但返回 `[]`（当前页面不再读取它）。完整变更与升级步骤见 [docs/RELEASE-NOTES-0.4.1.md](docs/RELEASE-NOTES-0.4.1.md)。

## 0.4.0 — 2026-12-28（DSH 0.4.0-alpha.1）

**0.4 活源码正式回迁 release 仓库，superagent 包发布 `0.4.0`；此前只在 release 分支上的 0.3.0 后修复全部保留。** 本版本把 `dsh-0.4-alpha.1` 的 DSH 0.4 适配（`36ac9b3`、`b56445c`、`bfd5ca3`）与 release 独有提交合并，并同步了仓库内看板包已有的 DSH 0.4 更新。GitHub Release 资产为 `dsh-windows-superagent-0.4.0.tgz`。

- **DSH 0.4 API、模型目录与 bundle 引擎适配** — 引入 `src/app/model-catalog.ts`，管理面板的模型列表改用 0.4 LLM registry；session 读取、工具枚举（`tools.getAll`）、bundle patch parser 与相关测试夹具同步 0.4 API。`engines.dsh` 为 `^0.4.0-alpha.1`，23 个 peer 与 dev 依赖对齐 0.4.0-alpha.1（Cordis `4.2.2-alpha.3`、schemastery `3.20.2-alpha.3`），Node 需求 22.19+ / 24+。
- **真实 board endpoint 与 watchdog 健康摘要** — superagent 启动后把实际 loopback URL 写入 `<stateDir>/board-endpoint.json`；board API 端口默认由 OS 分配（`DSH_SUPERAGENT_BOARD_PORT` 可覆盖），不再与其他实例抢 8916。带 board token 的只读 `GET /health` 只暴露 `weixin-poll` / `weixin-send` / `reply` 三块状态，供没有 launch token 的看门狗判断出站是否失败。
- **pending 回复的结果说清楚** — `orchestrator_reply` 在 `status=pending` 时明确返回 `delivered: false`、`note: 尚未送达，重试中`、`attempts` 与 `last_error`，不再把排队回复当作已送达。
- **保留 release 独有的微信推送窗口修复** — `ret=-2 errcode=0 prepare failed` 被识别为推送窗口关闭，回复保留在队列中按 30→60 分钟退避；同一联系人的新入站会清掉关闭状态并立即唤醒该会话的待发队列。`Effects.wake`、`Outbox.retry`、`RetryLater` 与 `KV.weixin.window` 一并保留。
- **保留 release 独有的可靠性与团队修复** — 4 秒有界关闭（`src/app/shutdown.ts`，flush 保留最后一次 800ms）；ready / 带问题的 blocked 报告以决策事件 steer 主会话（含运行中）；成员、工单执行器及其子代理看不到也不能调用 `mnemon_*` 记忆工具；主控在晚加载工具出现后重新计算工具白名单；晚加载的 `Team.dispose()` 仍随关闭流程释放。
- **默认提示词保留 rev12 / rev15 文本** — 角色提示词与三个团队段继续按原文加载（`promptExactFile`），`legacyDelivery` 供旧配置迁移；主控中文提示词中的遗留英文词 `member` 改为「成员」，其余文本不变。
- **看板 0.4 适配已包含在本版本仓库** — 使用 DSH 0.4 核心 `slots` 的 `sidebar.panellist` / `main` 独立注册看板（id `superagent-board`），「开始」页 guide 与右侧看板页签保留，顶部悬浮入口已移除；刷新轮询不重建成员区，保留鲸鱼装饰。
- **测试与 Windows 适配** — 修正 Windows 路径、换行、symlink/junction、Git sh 与 `GIT_CONFIG_GLOBAL` 相关的测试夹具；纯 POSIX 的 tmux／Python 服务脚本、chmod 权限位、无 `#!/bin/sh` 的 Feishu 消费脚本等 24 条用例在 Windows 上显式 skip。`pnpm --filter dsh-windows-superagent test`：1442 passed / 24 skipped / 0 failed；typecheck、build 与 `npm pack` 全部通过。
- **冲突取舍** — 0.4 源 `cordis.patch.yml` 把原型候选包 `@deepseek-ai/dsh-tool-web` / `@deepseek-ai/dsh-tool-fs-search` 注册进主控与 legacy 主控 preset；release 快照有意不打包这两个候选包（`tests/bundle-patch.spec.ts` 原本就断言不注册），本次保持 release 取舍。`BOARD_PORT` 采用 release 的默认 `0`，不恢复源里的固定 `8916`。完整取舍、测试基线与证据见本次发布报告。

## 看板 0.4 适配明细（2026-12-19—12-27，随 0.4.0 收录）

**DSH 0.4 适配版：看板迁入内置侧栏并补齐加载、入口与刷新体验；微信 push window 关闭可分类重试；心跳会主动收口已失效工单。** 本段覆盖 `28a8026..cd9b7f1` 的 10 个提交。

- **内置侧栏「看板」入口** — `053bffa`：board client 改用 DSH 0.4 核心 `slots` 的 `sidebar.panellist` 与 `main` 槽位注册（id `superagent-board`），不再依赖 better-sidebar；图标、主面板与 worker Session 过滤一起迁移。
- **首开防重入与假空态修复** — `9a75e26`：首轮加载期间保持 polling 占位，避免 3 秒轮询覆盖第一次数据；加载时显示「正在加载团队与工单…」「正在载入团队…」，不再闪现 0 成员空态。侧栏入口与主面板独立注册，主面板临时收起不会连带丢掉入口。
- **开始页 guide 卡与右栏看板页签** — `edf911e`：`sidebarRightTabs` 注册 `dsh-windows-superagent-board/right` 类型，在右栏「开始」页增加「看板」guide 卡片；点击后经 `sidebar.right.pane.tab` 在右栏直接打开看板，左栏隐藏或右栏全屏时也能进入。
- **顶部悬浮入口：最终移除** — `f05eea5` 曾加入顶部居中的「看板」快捷按钮；`cd9b7f1` 将其完全删除，连同 `layout` inject、`BoardQuickEntry`、内联样式和对应测试一起清掉。最终保留侧栏与「开始」页入口，不保留顶部悬浮 pill。
- **团队区刷新保持挂载** — `0d03a97`：定时刷新改为对成员卡、子代理条等做 DOM 差量更新，不再整块重建团队区，刷新轮询不会打断动画与卡片状态。
- **看板视觉修整** — `3e134d8`：去掉团队区内部滚动条，刷新按钮的蓝鲸装饰改为透明叠放；`4a533af`：刷新按钮内两条蓝鲸绕圈旋转（纯装饰，不改变刷新行为）。
- **微信 push window 关闭分类重试** — `10651ae`：iLink `ret=-2 errcode=0 prepare failed` 归类为 push window 关闭（官方参考为 24 小时，实测约在最后入站后 1 小时），走 `RetryLater` 保留队列并按 30→60 分钟退避；同一联系人的新入站会清除关闭状态并立即唤醒该会话的待发队列，`weixin-send` health 写明原因与下次重试。相关测试与文档同步。
- **心跳主动收口工单** — `e526e66`：心跳提示词「⑥ 任务状态整理」新增第 3 步，要求每轮主动把实际已完成、已被替代或已失效的 failed / blocked 工单收口，避免「待人工」堆积。

测试与文档同步更新：新增 refresh / web-poll 测试，更新 weixin outbox / effects 等测试与 `docs/006-deployment.md`、`docs/007-architecture.md`、微信 channel skill。适用 DSH 0.4.0-alpha.1。

## 未发布 — 2026-12-20（0.3.0 之后，本次已推送 origin/main）

**把 12-19 的 superagent / board 更新、桌面看门狗会话维护脚本和当前 rev15 主控 / 成员提示词一起发布。** 逐项说明与生效条件见 [docs/RELEASE-NOTES-20261220.md](docs/RELEASE-NOTES-20261220.md)。

- **superagent / board 更新 / Recent plugin updates** — 本地已提交的 `9cd290a`（rev12 默认提示词）、`537da26`（飞书文字清理）、`ab82389`（对齐测试）与 board 的 `3323f79`、`60f2636`、`6365782`、`f2ec09b`、`d13232f` 等共 20 个提交已核对齐全、工作区干净，本次推送 `origin/main`。生效：目标机器更新插件并重启 DeepSeek Harness。
- **看门狗会话维护 / Watchdog session maintenance** — 新增 `tools/desktop-watchdog.ps1`、`tools/session-log-autotruncate.mjs`、`tools/session-log-autotruncate-hidden.vbs` 原样快照与 `tools/README-watchdog.md`。每小时 tick；`.bak` 保留 7 天、归档保留 30 天；`status.json` 写纯 ASCII 摘要；裁切复用 surface-preserving 的 `shrinkPreservingSurface`，保持当前上下文节点、压缩摘要和结构事件不变。替换后再读回前缀，跑 catalog/format/store 三层校验并比对 surface 签名；失败自动从 `.bak` 还原并在 manifest 标记 `rolled-back`。生效：需在目标机器部署并重启看门狗进程；仅推送仓库不会启用维护。本机运行时裁切安全修复已单独完成并验证，`tools/` 为最终脚本快照。
- **主控 / 成员提示词 rev15 / Role prompts** — 主控默认文本加入「补充信息必须插入」：给正在跑的成员补充上下文用 `steer` 直接插入当前回合，后续连续性工作用 `queue`。成员默认文本与 rev15 一致；团队三段保持 rev12 入仓内容，飞书文字仍不在内置角色提示词中。测试与文档已同步默认文本哈希、长度上限和 steer / queue 断言。生效：升级插件并重启 DeepSeek Harness；有手工覆盖的团队需在提示词面板确认新默认。

## 未发布 — 2026-12-19（0.3.0 之后，已并入 2026-12-20 发布）

**成员不再接触 mnemon 记忆系统；看板成员区恢复左右分列并修好窄侧栏；工单区改成三列并排、每列前 5 条带翻页；主控报告唤醒与工具白名单修复。** 详细说明见 \docs/RELEASE-NOTES-20261219.md\。

- **成员禁用 mnemon 工具 / Members lose mnemon tools** — 成员会话隐藏并拒绝全部 \mnemon_*\ 工具；mnemon idle review 对成员暂停（\gentTeams: pause\）；主控 idle review 上限 \maxPerSession: 200\。
- **报告立即送达主控 / Ready reports steer the main Session** — ready 与 blocked-question 报告直接 steer 主控当前回合；progress 报告仍排队。
- **主控工具白名单重算 / Main tool allow recomputed** — 晚加载的 MCP/记忆/web 等工具不再被白名单漏掉。
- **有界退出 / Bounded shutdown** — teardown 4 秒总预算（宿主 5 秒强退），session flush 保留 800ms。
- **成员区左右分列 / Member lanes** — N>7 时左右各半列，主控居中；窄侧栏也保持两列；跨列拖拽保持全局顺序。
- **工单区三列并排 + 翻页 / Ticket columns and pagers** — 进行中 / 待人工 / 已结束，每列每页 5 条。
- **实例级 board 端口 / Instance-scoped board endpoint** — 默认 OS 分配的 loopback 端口，读 per-instance endpoint 文件。
- **回滚** — subagent 本地工具改动（1eca7e4）已由 0f102bf 撤销。

## 0.3.0 — 2026-12-08

**这次更新把主控和成员的用法补齐了：工具可以自己选，成员交活后能立刻叫醒主控，界面在高内存时会提醒刷新，任务有了标准规划文件，团队也能在面板里直接管理。默认值没有偷偷扩大权限。**

- **成员工具可以自己选 / Role tool selection** — 设置 → 角色工具现在会列出主控和成员各自能用的工具，可以逐项勾选并保存。全新安装的默认仍然是原来的主控 8 个、成员 20 个，不会因为升级突然多出一堆权限；记忆写入类工具默认关闭，页面会明确提示风险；强制回报工具 `orchestrator_team_report` 永远保留，不会被误关。Argo 等工具按插件注册的真实名字显示。
- **成员交活后主动叫醒主控 / Wake the main Session for reports** — 新增开关 `wakeOnTeammateReport`，默认开启。成员提交「已完成」或「需要你决定」的报告时，如果主控正空闲，会立刻唤醒它读取报告，不再让报告压在队列里等下一条用户消息。开关在「设置 → 角色工具」页面顶部，可随时关闭。唤醒失败只记警告，不影响成员回报。
- **界面内存看门狗 / Memory watchdog** — 当界面内存达到约 1.6 GiB，且会话空闲、没有未发送草稿、没有拖拽操作时，右下角会出现提示，建议手动刷新；它不会自动刷新，也不会在你打字或拖拽时打扰。点「稍后再说」会安静 30 分钟。
- **任务有标准规划文件 / Planning files** — 工单开始时会准备 `task_plan.md`、`notes.md`、`deliverable.md`；成员报「完成」前会检查这些文件是否齐备。工单还能关联项目计划和状态，重启后能恢复，并留下审计记录。
- **团队管理面板 / Team panel** — 可以在设置页直接新增、改名、改职责、发消息、查看成员状态和审计记录；每个成员还能单独屏蔽不需要的工具，强制回报工具不受影响。
- **心跳改为按活动空闲触发 / Activity-based heartbeat** — 不再机械地按固定间隔催进度，而是看主会话最后一次真实交互之后是否 idle，再决定是否发心跳，减少不必要的打扰。
- **自清理开关 / Self-clean settings** — 失败作业记录、空闲宿主重启（默认关闭，只做演练）和已结束工单的会话清理，都能在设置页单独开关。
- **微信图片能直接看 / WeChat image handling** — 微信收到的图片会下载到本地状态目录，技能说明里写明了如何从触发文本的文件名找到完整路径并查看；视频和文件仍只作为消息存在，不自动下载。
- **看板修复 / Board fixes** — 清理了残留的临时成员卡片，卡片按真实工单生成；右键可以从成员卡片打开它对应的会话；看板头部在任何宽度都保持单行，刷新按钮不再独占一行。
- **其他修复** — 修正主面板被重复激活的问题；补上成员管理接口对请求体的读取；成员 brief 能正确显示；增加角色工具、团队面板、唤醒开关和内存提示的测试。

升级说明：现有数据和状态目录保持不变；新代码需要重启 DeepSeek Harness 后生效。默认工具权限、默认心跳频率和已有配置值都没有在本次升级中悄悄改动。

## 0.2.6

- **The question card now times out after 100 s / 选择卡 100 秒超时** — `ask_user_question` runs in `timed`
  mode for the orchestrator presets. A card nobody answers returns `pending` and the turn continues, so a
  person away from the UI no longer blocks the session or the Source inbox behind it (WeChat messages used
  to queue indefinitely). The question stays answerable afterwards.
  主控 preset 的 `ask_user_question` 改为 `timed` 模式：无人应答 100 秒后返回 `pending`、回合继续，
  不再无限阻塞会话与 Source 收件箱（此前微信消息会一直排队）。

- **GitHub is optional: a local git repository stands in / GitHub 可选，本地 git 兜底** — a configured
  GitHub Source that cannot be probed (CLI unset, signed out, repository unreadable or read-only) is
  reported on the panel instead of stopping setup; an unconfigured Source downgrades silently. The
  deployment then works in a local repository: `executor.repositoryPath` (default
  `<stateDir>/workspace/repo`), created with `git init -b main` and one empty commit when missing. With an
  empty `executor.prepare`, a ticket workspace is prepared with `git worktree add`, so workers run without
  any remote; a non-empty prepare command behaves exactly as before. Without GitHub no `gh` shim or git
  credential helper is written and the GitHub Source stays paused.
  配置了 GitHub 但探测失败（CLI 未设置/未登录/仓库不可读或只读）只在面板提示，不再阻塞启动；未配置则
  静默降级。此时用本地仓库工作：新增 `executor.repositoryPath`（默认 `<stateDir>/workspace/repo`，
  缺失自动 `git init -b main` 并做一次空提交）；`executor.prepare` 为空时用工单目录 `git worktree add`
  准备，无远端也能开工；prepare 非空时行为不变。无 GitHub 时不写 `gh` 垫片与 git 凭据助手，GitHub Source 保持暂停。

- **The board's refresh button sits on the title line / 看板刷新按钮并入标题行** — the header stays a
  single row at every width: 「团队任务板」 on the left, the blue refresh button on the right. In the
  narrow sidebar it no longer takes a row of its own (the secondary "updated at" timestamp is hidden
  there instead). Refresh the board page to pick it up.
  看板头部在任何宽度下都保持单行：左侧标题、右侧刷新按钮；窄侧栏不再让按钮独占一行（次要的"更新于"
  时间戳在该宽度下隐藏）。刷新看板页面即可生效。

## 0.2.5

- Recognize environments written before the rename (`LEGACY_MARKERS`), so setup no longer ends
  `setupPending`/`agentCliSignedOut` on an upgraded installation.
- Register the pre-rename presets as aliases so sessions created before the rename resume.
- Append each startup step to `<stateDir>/boot.log`.

## 0.2.4

- Rename `dsh-superagent` → `dsh-windows-superagent` across packages, plugin ids, presets, host subpaths,
  bundled skills and scripts. Environment variables (`DSH_SUPERAGENT_*`), the state directory and KV keys
  are unchanged, so an upgrade keeps its data.

## 0.2.3

- The grill skill only opens the question card when a person must decide, and one round is one call
  carrying every question.

## 0.2.2

- Ask the person from the main Session with the official `ask_user_question` card (grill rounds).
- Board: temporary workers and the lead ticket are classified correctly.
