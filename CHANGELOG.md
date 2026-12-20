# Changelog

All notable changes to `dsh-windows-superagent` (formerly `dsh-superagent`) are recorded here.
This is a research prototype; entries describe user-visible behaviour, not a stability promise.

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
