# 工具暴露「全部可选」升级方案（2026-12-02）

> 目标：用户原话「全部工具都能暴露给成员和主控，用户拥有完全选择的权利」。
> **本轮只评估，不动代码/配置、不构建、不重启。**
> 与 2026-12-02 上一版 `tool-control-evaluation-20261202.md` 的区别：上一版 allow 配置仍受 preset 继承全集限制；本版要求三层全部打通，全集对主控/成员完整可见，勾选决定暴露。

## 0. 结论先行

**可满足，但必须三层一起改，且首次上线至少一次重启；之后勾选可望热生效（需隔离实测）。**

推荐形态：**一个「角色工具」设置页（主控 / 成员两栏）+ 服务端工具全集枚举 + 角色 allow 配置**，默认保持现状 8/20 不扩权；成员现有 deny 矩阵保留为"二次减法"，不并入（并入会牵涉旧配置迁移，收益低）。

三层缺口：

| 层 | 现状 | 要达到"全部可选"必须做什么 |
|---|---|---|
| preset 继承 | `cordis.patch.yml:28-207` 主控 preset 无 tool-web、检索插件；成员 preset 的 tool-web `fetch:false` | **改 preset `plugins:` 列表**，让全集包含所有 profile 已启用工具（不能只改 `availableTools()` 取法——它只能读该 scope 真继承到的工具，读不出未装载插件的工具） |
| restrict allow | 主控 `src/app/sessions.ts:567` 硬编码 8；成员 `WORK_TOOLS` 20（`:76-77`）+ `workOnly` `:594-602` | 两处改为读配置；allow 默认仍为 8/20，配置项新增 key 必须进 `Config.dict`（`:89-94` 拒绝未知 key） |
| deny 矩阵 | `src/app/team.ts:36-53,199-226`，只 deny preset 继承的工具 | **保留**，作为成员级二次减法；在角色工具页显示"最终生效 = allow ∩ preset 可见 − deny" |

## 1. “全部工具全集”到底是什么、怎么取全

### 1.1 现成枚举入口：有，但只能取“可见子集”

- `ctx.tools.schemas(scope?)`：`@deepseek-ai/dsh-tools/lib/types/index.d.ts:711` —— 返回该 scope 可见的工具 schema（`name/description/parameters`，`@deepseek-ai/dsh-llm/lib/types/types.d.ts:455-466`）；不传 scope 是全局视图。
- `get(name, scope?)`：`:690`；`register(definition)`：`:636`。
- 内部 `view(scope)`（`@deepseek-ai/dsh-tools/lib/index.js:2957-2982`）有 `restrictableNames`，但**是 private**，不能直接用。
- 结论：**没有公开的“所有已注册工具名（含被 mask 的）”枚举 API**。`schemas()` 给的是"当前可见"，被硬编码 allow 挡掉的工具不在主控视图里；被 preset 排除的工具连继承层都没有。

### 1.2 因此全集必须“拼”

可行取法（服务端，host）：

1. `ctx.tools.schemas()`（无 scope）→ 全局注册的工具；
2. 对主控/成员各自的 parent scope 取 `ctx.tools.schemas(parent)`（沿用 `team.ts:391-410` `availableTools()` 的 scope 口径）→ preset 继承层；
3. 合并去重得到“该角色可见全集”；但**这仍不是“profile 全部工具”**——preset 未装载的插件工具不在任何 scope 里。
4. 要真正全集：再加一份**静态清单**（从 profile 的 bundles / `cordis.patch.yml` 插件行推导，或从 `@deepseek-ai/dsh-client-ui-settings-plugin-inventory` 的 `agentPresets` 快照反推），与动态 `schemas()` 并集。**静态清单属于"自己拼"**，无法靠现有单一 API 拿全。

标记：**未核实**——跨 scope 合并后是否能拿到 `run_code` 之外的所有启用工具，需在隔离实例用一段只读脚本枚举验证。

### 1.3 preset 层：改 `plugins:` 还是改 `availableTools()`？

- **改 `availableTools()` 不可行**：它只能枚举 scope 中已继承/已注册的工具（`team.ts:391-410`），读不到没装进 preset 的插件（如主控没有 tool-web）。
- **改 preset `plugins:` 可行且是本仓可控范围**：`cordis.patch.yml:28-128` worker、`:133-207` router 的 `plugins:` 是显式列表；`dsh-agent-preset/lib/index.js` 的 `AgentPreset.Config.plugins` 就是 declarative preset（`asar` 内该包 index.js L16-24）。要让主控可选 web/检索类工具，必须把对应插件行加入 router preset；同理成员侧去掉 `fetch:false`（`:124-128`）才可勾选 web_fetch。
- 风险：preset 行变更属于宿主启动时装载的 profile 组成，**首次必须重启**；改多后可能引入 preset 间工具差异（默认值不变即可控）。

## 2. 主控与成员全集是否相同

**建议：同一“候选全集”，但分别勾选、分别保存。**

- 理由：主控与成员的 preset 用途不同（`cordis.patch.yml:33,138` description 明确"执行器专用"/"主 Session 专用"），强制同一 allow 会让"全选"把不适合主控的工具（如文件写入）一次性放开。
- 实现：配置分 `orchestratorTools.allow` / `workerTools.allow`；全集相同（已启用插件的并集），两栏独立勾选。
- 成员 deny 矩阵（团队页）继续生效：最终成员可见 = worker allow ∩ preset 可见 − team deny。主控无 deny 矩阵（团队矩阵只针对 teammate，`team.ts:36-53`）。
- `orchestrator_team_report` 强制不可关：它在成员自己的 scope（`team.ts:38`、产物 `lib/index.js:10412` 附近），restrict 不影响自己 scope 注册的工具，因此不会出现在可取消勾选的 allow 全集里。

## 3. 设置页形态与改动范围

### 页面

一个「角色工具」页，两栏：

- 左：**主控（router）**——工具全集 + 当前默认 allow（8）高亮；勾选保存。
- 右：**成员（worker）**——全集 + 当前默认 allow（20）高亮；下方显示每位成员 deny 的快链条接（保留现有团队页入口，不合并）。
- 每项显示真实注册名与来源（global / preset / 成员 scope），避免用户看到别名。
- 说明区硬写明写入约束（见 §5）。

### 改动范围（本仓 `C:\Projects\superagent`，不碰核心）

| 文件 | 改动 |
|---|---|
| `cordis.patch.yml:28-207` | preset `plugins:` 增补工具行（web / 检索等），让全集真正覆盖 profile 已启用工具；`fetch:false` 等限制按"默认不扩权"原则改为配置项或保持默认 false |
| `src/deployment.ts:51-94` | Config 增加 `orchestratorTools.allow` / `workerTools.allow`（volatile，带默认 8/20）；进 `Config.dict`，避免 `machineOf` 拒绝未知 key |
| `src/app/sessions.ts:567,76-77,594-602` | 两处硬编码 allow 改读配置；`shell` 变量与 `orchestrator_team_report` own-scope 语义保留 |
| `src/app/api.ts`、`src/app/http.ts` | 新增 GET/PUT `orchestrator/tools`（角色 allow 读取/保存）与 GET `orchestrator/tools/catalog`（全集枚举） |
| `src/client/` 新页、`route.ts`、`locales.ts` | 角色工具页 UI、两栏勾选、保存/恢复默认、来源标签、写入约束文案 |
| `tests/` | 配置默认、allow 过滤、未知名拒绝、真名保留（`mcp__argo__*`）、team deny 叠加 |

风险：中。最大风险是 preset 插件行变动影响启动；用"默认保持现状 + 隔离实例 G1–G7 + 回滚 patch"控制。

## 4. 技术约束逐条落地

1. **argo 真名**：注册名是 `mcp__argo__argo_search` 等（`dsh-mcp-client/lib/index.js:440-441,481,519` 拼 `mcp__<serverName>__<rawName>`）；配置与 UI 必须用真实名，禁止裸 `argo_search`。
2. **`restrict()` 未知名抛异常**：`@deepseek-ai/dsh-tools/lib/index.js:2893-2907` 对未知 allow/deny 名直接 throw。保存时必须用 `ctx.tools.schemas()` 的真实名集合校验；配置被外部改坏时回退默认而不是让会话绑定失败。
3. **`orchestrator_team_report` 强制不可关**：own-scope 工具（成员 scope 自己注册）不受 `restrict()` 影响（`dsh-tools/lib/types/index.d.ts:644` 注释、`:665-682`）；UI 不把它放进可取消列表。
4. **mnemon reconcile**：`dsh-mnemon/lib/index.js:17989-18001` 在 Source 未 ready 时注销整组 `mnemon_*`（历史会话工具数 0/3/17 跳动）。全集枚举要容忍"这次没出现"，配置保存不因短暂消失而删掉名字；`mnemon_status` 可显示当前是否可见。
5. **watermark 独立阻塞**：`C:\Users\xiao\.mnemon\state\idle-review\d3ee0555...json` 的 `attempts=200`，当前 `maxPerSession=20`（`dsh-mnemon/lib/index.js:629,13376-13389`），`persistWatermark:true` 会保留。工具全放开后 idleReview 仍可能不跑；需单独拍板是否做旧计数迁移/按 epoch 重置（**不改默认值**，只迁移历史脏数据）。
6. **默认值不扩权**：首次上线 `orchestratorTools.allow` 默认仍是 8 个、`workerTools.allow` 默认仍是 20 个；preset 增补插件行只扩大"候选全集"，不改默认 allow。

## 5. 写入权约束（按你定的原则写进页面说明）

> 用户 2026-09-26 明确反对"未经要求主动写记忆"；2026-12-02「不自动记录也不能让你主动记录，派人修」是恢复**能力**的授权，不是无限写授权。
>
> `mnemon_remember / mnemon_runtime_memory / mnemon_document_create / mnemon_document_manage / mnemon_memory_body_* / mnemon_link / mnemon_forget` 等写入类工具默认**不勾选**；用户勾选即明确授权。
> 开启后仅允许写：①用户明确给出的纠正/裁决；②用户明确要求保存的内容。不写进度、临时状态、一次性日志。
> 主控/成员分别授权，成员勾选不等同于主控授权。

## 6. 重启、热生效、风险与回滚

- **首次上线：至少一次重启**。原因：preset `plugins:` 是宿主装载的 profile 组成；新增插件行、新增 Config key 与新服务端代码都要宿主重新加载 bundle。建议只重启一次，同时装载所有改动。
- **之后勾选：目标为热生效，需隔离实测**。机制上 `Config` 大量字段是 volatile（`src/deployment.ts:51-87`），且团队 deny 已有"下一步重新装饰"路径（`team.ts:195-197`、`src/app/sessions.ts` 的 `redecorateOnStep`）；主控侧需加同样 re-decorate 触发，否则已加载的主控要新开/重载会话才吃到新 allow。
- **风险**：①preset 增补工具改变启动面；②allow 配置写坏导致 `restrict()` 抛错；③用户误解"全集可见=已授权"；④watermark 未迁移导致"工具有了但自动记录仍不跑"。
- **回滚**：配置层"恢复默认"；代码层 revert 本仓提交；preset 层还原 `cordis.patch.yml`；都不涉及 DSH 核心/桌面 profile 直接写入。
- **验收**：隔离实例（独立 DSH_HOME/端口）G1–G7；实测主控/成员工具列表包含勾选的 `mcp__argo__*` 与只读 `mnemon_*`；默认清单与现状一致；未勾选写入工具时调用失败；写入工具勾选后仅按 §5 两类场景产出。

## 7. 未核实事项

- `ctx.tools.schemas(parent)` 与静态清单并集是否等于"profile 全部已启用工具"（需隔离实例枚举脚本）。
- 配置改动后主控是否可在不重启、不新开会话的情况下 re-decorate（需实测）。
- `attempts=200` 的 watermark 是否确为 11-30 自动记录停止的唯一原因（离线高可信，未在线复核）。
