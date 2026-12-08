# SuperAgent 工单验收门槛：planning-with-files 三文件纪律

> 状态：Phase 0 草案（2026-11-27）。本文件定义 SuperAgent 工单的三文件纪律与验收门槛；Phase 1 负责把其中可机器检查的部分落到 orchestrator 插件硬门，Phase 2 负责 prompt/模板升级。本文件是"规则源"，不是实现本身。

## 1. 目标

把 `planning-with-files` 的三文件纪律从"建议"升级为 SuperAgent 工单的**默认工作协议**：

- **L1 Prompt 先行**：成员接单后先建文件，再动手。
- **L2 派单模板强制**：主控派单时显式要求三文件路径与 done 条件。
- **L3 工单脚手架**：`orchestrator_ticket_create` / ticket init 自动生成三件套骨架。
- **L4 工具侧硬门**：`orchestrator_team_report` / 工单收口 / `done` 状态流转前检查三文件。

L1/L2 由 prompt 和流程承载；L3/L4 由插件代码承载。任何单层失效时，其他层仍能兜底。

## 2. 三文件定义（SuperAgent 映射）

SuperAgent 工单目录下的三件套：

| 文件 | 角色 | 对标上游 | 必须回答的问题 |
|---|---|---|---|
| `task_plan.md` | 计划与进度 | `task_plan.md` | 要做什么、分几步、当前卡在哪、done 条件是什么 |
| `notes.md` | 过程证据 | `findings.md` + `progress.md` 合并后的过程记录 | 做了什么、看到了什么、试过什么、证据在哪里 |
| `deliverable.md` | 最终交付物 | 新增（上游无直接对应） | 最终结论、交付内容、验证结果、遗留问题 |

> 上游 planning-with-files 使用 `task_plan.md / findings.md / progress.md`。SuperAgent 统一映射为 `task_plan.md / notes.md / deliverable.md`，避免成员在两套命名间摇摆。`findings.md`/`progress.md` 可作为 notes 的内部结构参考，但验收只认三件套。

### 2.1 `task_plan.md` 最低要求

- 标题含工单号/工单主题。
- 有明确 **Goal / Done 条件**（可勾选）。
- 有拆分步骤（phase/step/checklist 任一形式均可），每步有状态：`pending | in_progress | complete`。
- 当前状态与阻塞点可见（不能全是 pending 但已开工；不能全 complete 但 deliverable 未写）。
- 允许执行中更新，但不得在未说明原因的情况下删除已记录的失败路径。

### 2.2 `notes.md` 最低要求

notes 是"过程证据"，不是聊天记录。至少包含：

- **关键命令**：实际执行的命令/工具调用（可摘要，但要能复现）。
- **关键输出**：决定下一步的输出摘要（错误码、行数、测试结果、grep 命中等）。
- **错误与尝试**：失败了什么、为什么、换了什么方案；同一错误重复出现要升级策略。
- **证据路径**：涉及的文件路径、行号、commit、日志路径、截图路径。

推荐结构（不强制章节名，但信息必须存在）：

```md
# Notes: <ticket-id>

## 关键命令与输出
- ...

## 错误与尝试
- ...

## 证据索引
- path:line — 说明
```

### 2.3 `deliverable.md` 最低要求

deliverable 是"给主控/用户看的最终结果"，不是过程流水。必须包含：

- **状态**：`已完成` / `部分完成` / `阻塞` 三选一，写在显眼位置（标题或首行字段）。
- **结论先行四段**（固定顺序）：
  1. **结论**：一句话说清做成了什么，或当前状态。
  2. **证据**：能验证结论的命令、数字或文件路径。
  3. **未完成/阻塞**：还剩什么、卡在哪里；没有就写"无"。
  4. **需要拍板**：需要主控或用户决定的事；没有就写"无"。
- **变更清单**：改了哪些文件/配置/行为；无变更写"无"。
- **验证**：跑了什么、结果是什么；没跑写明原因。
- **遗留风险/后续**：没有写"无"。

推荐模板：

```md
# Deliverable: <ticket-id> <title>

- Status: 已完成 | 部分完成 | 阻塞
- Owner: <member>
- Date: YYYY-MM-DD

## 1. 结论
...

## 2. 证据
- 命令：...
- 文件：path:line
- 结果：...

## 3. 未完成/阻塞
无

## 4. 需要拍板
无

## 变更清单
- ...

## 验证
- ...

## 遗留风险/后续
无
```

## 3. 工单生命周期门槛

| 动作 | 谁做 | 硬门槛 | 不满足时 |
|---|---|---|---|
| 派单 | 主控 | 派单消息包含三文件路径、done 条件、验收口径 | 不得派单；先补齐派单模板 |
| 接单 | 成员 | 先创建/确认三件套，再动手 | 成员第一条动作必须是建文件/读计划 |
| 过程汇报 | 成员 | `orchestrator_team_report` 可发 progress，但 notes 应同步关键证据 | progress 不替代 notes；收口前必须补齐 |
| 收口 report | 成员 | 三文件存在且非空；deliverable 含四段 + 状态 | L4 拒绝 `ready` report（Phase 1） |
| 工单 done | 主控/系统 | deliverable 状态=已完成 且四段完整 且证据可定位 | L4 拒绝 `done` 状态流转（Phase 1） |
| blocked | 成员 | deliverable 状态=阻塞，写清阻塞点与需要拍板事项 | 可收口为 blocked，但不能伪装成 done |

## 4. 角色分工

| 角色 | 责任 | 禁止 |
|---|---|---|
| 主控 | 用派单模板派单；验收时看三文件而不是只听口头结论；拒绝无证据 done | 不得绕过门槛直接把工单标 done |
| 成员 | 接单先建文件；过程写 notes；收口写 deliverable；report 引用证据 | 不得只在聊天里汇报而不落盘；不得伪造"已完成" |
| 编排插件 | L3 自动建骨架；L4 在 report/done 前检查；拒绝时返回缺失项 | 不得静默放行；不得自动替成员编造 deliverable |

## 5. Phase 1 插件硬门验收点（实现规格）

Phase 1 实现时，以下检查必须可机器执行：

1. **L3 脚手架**：`orchestrator_ticket_create` / ticket init 在工单目录创建 `task_plan.md`、`notes.md`、`deliverable.md`。若已存在，不覆盖已有内容。
2. **L4 report 门**：`orchestrator_team_report` 在 `state=ready` 时检查三文件存在、非空、deliverable 包含 `Status`/状态字段与四段标题（或等价标记）。缺失则拒绝并返回缺失清单。
3. **L4 done 门**：工单 `done` 状态流转前执行同样检查；blocked 可放行但 deliverable 状态必须为"阻塞"。
4. **拒绝信息**：必须明确列出缺失项与修复动作，例如"缺少 deliverable.md 第 2 节 证据"。
5. **不误伤**：progress report 不被硬门阻塞；只读/查询类小任务若豁免，必须有显式豁免标记，不得默认豁免。

## 6. 反模式（明确禁止）

- 只在聊天里说"做完了"，没有 deliverable。
- deliverable 写"已完成"但证据栏为空或"见聊天记录"。
- notes 只有结论没有命令/输出/错误。
- task_plan 全程不更新，结束时一次性补写。
- 用上游 `findings.md/progress.md` 替代 SuperAgent 三件套且不做映射（允许内部参考，不允许替代验收文件）。
- 主控看到缺门槛仍手动 done。

## 7. 采用与迁移

- 新工单：Phase 1 合入后默认启用 L3/L4。
- 存量工单：不强制回填；但进入 done 前必须补齐三件套。
- 小任务豁免：由主控在派单时显式标注 `plan_files: exempt`（Phase 1 设计项），豁免必须有理由；默认不豁免。

## 8. 来源与版本

- 上游方法：`OthmanAdi/planning-with-files@189fd09` (v3.29.1)，安装于 `~/.workbuddy/skills/planning-with-files/`（DSH 适配版 `3.29.1-dsh.1`）。
- SuperAgent 映射：本文件定义的 `task_plan.md / notes.md / deliverable.md`。
- 本文件只定义门槛；实现以 `C:\Projects\superagent` Phase 1 变更为准。
