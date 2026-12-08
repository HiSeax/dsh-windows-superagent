# SuperAgent planning-with-files：派单模板与成员 brief 补丁（Phase 0 产物）

> 状态：Phase 0 草案（2026-11-27）。本文件给主控落地 prompt/brief 时直接使用。标注 **[Phase 2，暂不实施]** 的段落不要现在应用。

## A. 派单模板（主控 → 成员）

主控在派单/分配工单时，消息必须包含以下字段。缺字段不得派单。

```text
【工单】<ticket-id> <title>
【目标】<一句话目标>
【Done 条件】<可验证的完成条件，至少 1 条>
【三文件】
- task_plan.md: <工单目录>/task_plan.md
- notes.md: <工单目录>/notes.md
- deliverable.md: <工单目录>/deliverable.md
【验收口径】
- deliverable.md 状态必须为：已完成 / 部分完成 / 阻塞（三选一）
- deliverable.md 必须包含结论先行四段：1) 结论 2) 证据 3) 未完成/阻塞 4) 需要拍板
- notes.md 必须记录关键命令、关键输出、错误与尝试、证据路径
- 未跑验证要写明原因，不得写“应该没问题”
【约束】<范围、禁止项、预算/时间>
【上下文】<相关文件、上游工单、参考路径>
```

### 派单最小示例

```text
【工单】T-20260413-xxx 为 ticket_create 加三文件脚手架
【目标】在工单创建时自动生成 task_plan.md/notes.md/deliverable.md 骨架
【Done 条件】1) 新建工单目录包含三文件；2) 已有文件不被覆盖；3) 单测覆盖创建与幂等
【三文件】
- task_plan.md: tickets/T-20260413-xxx/task_plan.md
- notes.md: tickets/T-20260413-xxx/notes.md
- deliverable.md: tickets/T-20260413-xxx/deliverable.md
【验收口径】
- deliverable.md 状态必须为：已完成 / 部分完成 / 阻塞（三选一）
- deliverable.md 必须包含结论先行四段：1) 结论 2) 证据 3) 未完成/阻塞 4) 需要拍板
- notes.md 必须记录关键命令、关键输出、错误与尝试、证据路径
- 未跑验证要写明原因，不得写“应该没问题”
【约束】只改 src/app/tools/main.ts + 对应测试；不改 config 默认值
【上下文】见 docs/planning-with-files-acceptance-gate.md
```

## B. 成员 brief 补丁（主控写入成员 brief/prompt）

以下文本块可直接追加到成员 brief 的"工作纪律"或"汇报规范"段落。主控落地时按实际 brief 结构微调标题层级即可。

### B1. 三文件纪律（建议立即落地，Phase 0/1 适用）

```text
## 三文件纪律（planning-with-files）

接到工单后，先确认工单目录下三文件存在，再动手：
- task_plan.md：计划、步骤状态、done 条件、当前阻塞
- notes.md：关键命令、关键输出、错误与尝试、证据路径/行号/commit
- deliverable.md：最终交付物，状态必须写 `已完成` / `部分完成` / `阻塞`

规则：
1. 先建文件再动手；没有三文件不开始实质工作。
2. notes.md 是过程证据，不是聊天记录；关键命令/输出/错误/证据路径要落盘。
3. deliverable.md 必须结论先行四段：1) 结论 2) 证据 3) 未完成/阻塞 4) 需要拍板。没有的写“无”。
4. 未跑验证写明原因，禁止写“应该没问题/大概可以”。
5. 只有 deliverable.md 状态为“已完成”且四段完整、证据可定位，才可报 ready/done。
6. 卡住时把 deliverable.md 标为“阻塞”，写清阻塞点与需要拍板事项，不得伪装完成。
```

### B2. 主控收口约束（建议立即落地）

```text
## 主控收口约束

- 成员未提供三文件路径或 deliverable 未达门槛时，不得收口为 done。
- 验收看三文件与证据，不只看聊天结论。
- 派单必须带三文件路径、done 条件、验收口径。
```

### B3. 报告模板升级补丁 [Phase 2，暂不实施]

> 仅在 Phase 1 硬门稳定后应用。应用前需同步更新 `TEAM_REPORT_TEMPLATE`（`src/app/sessions.ts`）与对应测试。

```text
## orchestrator_team_report 模板（Phase 2）

summary 必须按以下固定顺序：
1. 结论：一句话说清做成了什么，或当前状态。
2. 证据：能验证结论的命令、数字、文件路径/行号/commit。
3. 文件路径：task_plan.md / notes.md / deliverable.md 的实际路径；无则写“无”。
4. 未完成/阻塞：还剩什么、卡在哪里；没有就写“无”。
5. 需要拍板：需要主控或用户决定的事；没有就写“无”。

ready 报告前必须确认 deliverable.md 状态为“已完成”或明确“部分完成/阻塞”且与 state 一致。
```

## C. 建议的 prompt 落地点（供主控实施）

| 落地点 | 建议内容 | 优先级 | 备注 |
|---|---|---|---|
| 主控派单 prompt / ticket dispatch 模板 | A. 派单模板 | P0 | Phase 0 即可落地 |
| 成员 brief / system prompt | B1 三文件纪律 | P0 | Phase 0 即可落地 |
| 主控验收 prompt | B2 主控收口约束 | P0 | Phase 0 即可落地 |
| `TEAM_REPORT_TEMPLATE` + sessions.ts 描述 | B3 报告模板升级 | P2 | 等 Phase 1 稳定后；需改代码+测试 |
| orchestrator_ticket_create 模板 | L3 三件套骨架 | P1 | 代码改动，见 gate doc |

## D. 不要做的事

- 不要把上游 `findings.md/progress.md` 原样当成 SuperAgent 验收文件名；映射规则以 gate doc 为准。
- 不要在 Phase 1 未落地前宣称“硬门已生效”。
- 不要让成员把三文件写成空壳应付门槛；Phase 1 L4 只查存在/非空/关键段落，内容质量仍需主控验收。
- 不要默认豁免小任务；豁免必须显式标注并有理由。
