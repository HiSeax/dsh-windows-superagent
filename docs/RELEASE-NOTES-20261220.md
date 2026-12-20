# 发布说明 — 2026-12-20

日期：2026-12-20
范围：`dsh-windows-superagent` 0.3.0 之后的本地改动，加上桌面看门狗会话维护与当前 rev15 提示词；本次推送到 `origin/main`。12-19 的详细说明见 [RELEASE-NOTES-20261219.md](RELEASE-NOTES-20261219.md)。

## 一、最近的 superagent 与 board 更新

本地已提交内容齐全、工作区干净，本次一并推送，没有重新实现：

- superagent：`9cd290a`（rev12 提示词入默认）、`537da26`（清理内置提示词里的飞书文字）、`ab82389`（对齐回归测试）。
- board：`3323f79`、`60f2636`、`6365782`、`f2ec09b`、`d13232f`（临时工卡片字体与主控居中、连线直角与圆角、窄栏分列边界）。
- 连同 12-19 的成员 mnemon 禁用、报告唤醒、三列工单与翻页、实例级 board 端口等改动，共 20 个本地提交领先远端。

**生效条件**：这些是插件源码更新；目标机器更新插件后重启 DeepSeek Harness 才会加载新代码。已有状态目录和配置继续沿用。

## 二、看门狗与会话维护（新增发布副本）

新增 `tools/` 下的三个文件，均为本机运行时脚本的原样快照，未修改运行时原文件：

- `desktop-watchdog.ps1` — 主机看门狗。会话维护每小时 tick 一次，暂停文件或上一次未结束会跳过；状态文件 `desktop-watchdog-status.json` 的 `sessionMaintenance` 记录起止时间、退出码、ASCII 摘要和下次时间。
- `session-log-autotruncate.mjs` — 会话日志维护。仅当磁盘日志超过 30 MiB 时按当前 surface 结构裁切：只把不在最终 surface 上的消息体替换成短桩，保留结构/关系/状态事件、压缩摘要和当前上下文节点；不再保留“最近 20 MiB 原始帧”。归档被替换的原始事件，`.bak` 备份保留 7 天，归档日志保留 30 天；`status.json` 为纯 ASCII 摘要。
- `session-log-autotruncate-hidden.vbs` — 隐藏窗口启动器，避免前台命令行窗口。
- `tools/README-watchdog.md` — 部署、环境变量覆盖与验证方法。

裁切修复为 surface-preserving：复用 `shrinkPreservingSurface`，先回放 DSH surface，只把不在最终 surface 上的消息体替换成 stub；结构/关系/状态事件、压缩摘要与当前上下文保持不变（规则版本 `2026-12-20-surface-preserving-v2`）。替换后重新读取写入前缀，跑 catalog restore + v4 format relationships + store `validateSessionLog`（带 image-offload 投影）三层校验，并比对 surface 签名；失败时自动从精确 `.bak` 回滚并在 manifest 标记 `rolled-back`。活跃追加 delta 同样做三层校验和 combined surface 签名比较。

**生效条件**：仓库中的副本只是发布物。需要在目标机器部署这三个脚本并重启看门狗进程才会生效；可先以 `-Once -CheckOnly` 加临时状态路径做无副作用检查。本投递没有重启 DSH，也没有停止现有看门狗。

## 三、主控 / 成员提示词（rev15）

- 主控（`prompts/orchestrator.md`）同步当前 rev15 文本，新增「补充信息必须插入」规则：给正在跑的成员补充上下文/纠正/新线索用 `orchestrator_team_message` 的 **steer** 直接插入本轮；后续连续性工作与普通进度通知用 **queue**。
- 成员（`prompts/worker.md`）沿用 rev15 的内置文本，与运行时一致，无需覆盖；rev12 入仓的五段（主控、成员、沟通、工单范围、交付要求）结构保留；飞书文字继续不进入内置角色提示词。
- 回归测试更新了默认文本哈希、角色长度上限和 steer/queue 规则断言，文档同步标注默认来自 rev12 团队段 + rev15 主控段。

**生效条件**：插件升级并重启 DeepSeek Harness 后，内置默认才更新。已经手工保存过提示词覆盖的团队需要在提示词面板确认新默认（覆盖优先级仍高于内置）；仅推送仓库不会改写既有会话正在使用的版本。

## 四、验证摘要

- 副本回归：主控 189,599,253→20,198,202 B，surface 节点 1,081；b6e 170,615,820→22,260,495 B，1,856 节点；牛牛玩家 70,514,788→7,557,452 B，698 节点。三层校验全部 OK。
- 真实写入链路：独立 DSH 实例加载裁后的主控历史，host 继续追加事件（含一次成功 UI 回合 `reply with pong` → `pong`），再停止/重启加载；surface 节点从 1,081 小幅增至 1,093，上下文字符从 2,246,842 增至 2,268,825，没有回到 9,994，也没有 `SessionFormatError` 或 HTTP 400。
- 回滚演练：注入 post-replace 校验失败后自动从 `.bak` 还原，目标 sha256 与裁前一致，manifest `status=rolled-back`。
- 门禁：`node --check tools/session-log-autotruncate.mjs`、watchdog PowerShell Parser、superagent typecheck/build、prompts/cards 回归、board typecheck/87 tests/build 通过。完整 `pnpm check` 在 Windows 上因 POSIX-dependent 测试失败（`sleep`/`sh`/`python3` 缺失）；`panel-prompts.spec.tsx` 1 个既有 `skill/grill` 标签断言与 board smoke 1 个既有降级横幅断言失败，均不涉及本次改动文件。

## 五、本次未做

- 未删除任何文件；没有重启 DSH 或看门狗。本机运行时裁切安全修复（surface-preserving、post-replace 签名校验、失败从 `.bak` 回滚、7 天 `.bak`/30 天归档清理）已在发布前单独完成；`tools/` 是最终脚本快照，但部署到目标机器仍需按上文重启看门狗。
- 没有为看门狗新增运行时服务；部署由目标机器的运维决定。本次只是把发布副本和说明推到 GitHub，不改变任何正在运行的本机实例。
