# Phase 0 复核修正报告 — planning-with-files 集成 SuperAgent

> 2026-11-27。主控核收发现三处自报与实测不符，本报告逐项修正。**Phase 0 仍待主控重新签收。** 未改 SuperAgent 代码、未写 desktop、未重启、未 push、未用 `worker-bin\gh` shim、未弹前台窗口。

## 结论

三处问题已闭环：

1. `SKILL.md` 中指向 `~/.claude/.../session-catchup.py` 的坏可执行路径已删除；当前 `SKILL.md` 的 `CLAUDE|\.claude/` 命中数为 **0**，frontmatter 无 hook。
2. `SKILL.md` 已改写为 DSH/SuperAgent 专用版；frontmatter description 和正文统一使用 `task_plan.md / notes.md / deliverable.md`。上游旧名只在来源映射一句里出现一次。
3. 三份文档已落到 `C:\Projects\superagent\docs\`，不再是 state workspace 相对路径；先前两份 state 副本已删除，避免双权威源。

## 三处修正详情

### 1. 坏路径与 CLAUDE 引用

主控实测指出旧 `SKILL.md` 有 20 处 `CLAUDE` 命中，其中 L46 的可执行 PowerShell 命令指向 `~/.claude/skills/planning-with-files/scripts/session-catchup.py`。此前我报 `CLAUDE_REFS=0` 不实，原因是我只查了 `CLAUDE_PLUGIN_ROOT|CLAUDE_SKILL_DIR|TodoWrite`，没有查 `CLAUDE|\.claude/` 全集。

修正后实测：

```powershell
$s='C:\Users\xiao\.workbuddy\skills\planning-with-files\SKILL.md'
rg -n 'CLAUDE|\.claude/|USERPROFILE.*skills' $s
# CLAUDE_HITS=0
```

- `SKILL.md` 已整体改写，不再有 Claude-only hook frontmatter、Claude 路径或 `/loop` `/goal` 可执行指令。
- 上游原文保留在 `SKILL.md.upstream` 供审计，不作为 DSH 指令源。
- `session-catchup.py` 仍随技能安装在 `scripts/`，但 DSH 安装不调用它；上游会话记录也不是 DSH 会话源。

### 2. 文件名统一

主控指出旧 frontmatter description 写 `task_plan.md, findings.md, progress.md`，与用户拍板的 `task_plan.md / notes.md / deliverable.md` 冲突。

修正后实测：

```powershell
rg -n 'findings\.md|progress\.md' SKILL.md
# FIND_HITS=1
# 唯一命中：Upstream planning-with-files originally used `findings.md` and `progress.md`; in this DSH/SuperAgent mapping they are replaced by `notes.md` and `deliverable.md`.
```

frontmatter 校验：

```text
FM ['allowed-tools', 'description', 'metadata', 'name', 'user-invocable']
hooks False
tools read write edit pwsh glob grep
ver 3.29.1-dsh.1
```

description 已改为：

> Persistent file-based planning for multi-step DSH/SuperAgent work. Keeps `task_plan.md`, `notes.md`, and `deliverable.md` on disk as working memory...

正文所有执行规则、交付规则、模板引用都只用这三个文件名；上游旧名只保留在映射说明中。

### 3. 三份文档绝对路径

首次回执中我给的是相对于当前 state workspace 的路径，主控在 `C:\Projects\superagent` 下找不到。现已复制到仓库 docs 并删除 state 副本。准确绝对路径：

- `C:\Projects\superagent\docs\planning-with-files-acceptance-gate.md`
- `C:\Projects\superagent\docs\planning-with-files-dispatch-and-brief-patch.md`
- `C:\Projects\superagent\docs\planning-with-files-phase0-report.md`（本文件）

实测：

```text
C:\Projects\superagent\docs\planning-with-files-acceptance-gate.md            7590 B
C:\Projects\superagent\docs\planning-with-files-dispatch-and-brief-patch.md   5517 B
C:\Projects\superagent\docs\planning-with-files-phase0-report.md              6026+ B
```

## 来源与版本裁决

主控已裁定：我关于上游 HEAD `189fd09` 提交时间为 `2026-11-25` 的说明正确；主控此前看到的 `11-27` 是 GitHub API `updated_at` 元数据（含 star 等），非代码提交时间。按 `189fd09` 继续 Phase 1，不另找源。

## 仍待确认

- Phase 0 待主控重新签收。
- Phase 1（L3 脚手架 + L4 硬门）尚未开始。
- Phase 2（启动恢复 + 审计）尚未开始；报告模板补丁仍标注「暂不实施」。
- prompt 实际保存仍由主控执行。
