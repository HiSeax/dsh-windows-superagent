# 工具暴露机制与「完全可控」方案评估（2026-12-02）

> 结论先行：当前是**三层叠加**——preset 决定继承哪些插件/工具，`tools.restrict()` 再做角色硬编码 allow/deny，团队页 deny 矩阵只能**减法**。要做「设置页可操作的完整工具集」，最接近用户目标的是 **A：把 allow 提升为 superagent 配置 + 在 Superagent 面板做角色工具设置页**；B 只能管成员且要先改 preset；C 要改 DSH 核心，风险最高。
>
> 本轮只读评估，**未改任何代码/配置、未构建、未重启**。

## 1. 现状三层机制（证据）

### 第一层：preset 继承

- 主控 `ROUTER_PRESET = 'dsh-windows-superagent-router'`、成员 `WORKER_PRESET = 'dsh-windows-superagent-worker'`：`src/app/sessions.ts:60-63`（构建产物 `lib/index.js:9945-9946`）。
- 创建/纠正 preset：`src/app/sessions.ts:285-296`（产物 `lib/index.js:10211-10218`）通过 `ctx.inject(['agentPresets'])` + `select()`；
  `ensure()` 创建会话时指定：`src/app/sessions.ts:304-318`（产物 `lib/index.js:10238`）。
- preset 定义**不在 DSH 核心 asar**：就在本仓库 `C:\Projects\superagent\cordis.patch.yml`——
  - 成员 preset：`cordis.patch.yml:28-128`，`plugins:` 显式列出 tool-fs / fs-search / jobs / skill / todo / subagent / tool-web（`fetch: false`）等；
  - 主控 preset：`cordis.patch.yml:133-207`，`plugins:` 显式列出 shell/pwsh / tool-fs（`write:false, edit:false`）/ tool-jobs / skill / ask-user / compaction，**没有 tool-web、没有检索插件**。
- 更正主控先前“找不到 preset 工具列表定义、疑在 asar”的说法：本仓库 patch 有完整 `plugins:` 列表；它是**插件列表**而非 `tools:` 数组，工具由这些插件注册。

### 第二层：角色硬编码 restrict

- 主控：`src/app/sessions.ts:567`（产物 `lib/index.js:10574-10582`）——`ctx.tools.restrict({ allow: ['skill', shell, 'read', 'read_image', 'job_output', 'job_list', 'job_kill', 'ask_user_question'] })`，`shell` 是变量（`shellToolOf(agent)`，Windows 为 `pwsh`），不是字符串。
- 成员：`src/app/sessions.ts:76-77`（产物 `lib/index.js:9953`）`WORK_TOOLS` 20 个；`workOnly()` 在 `src/app/sessions.ts:594-602`（产物 `lib/index.js:10606-10612`）先 `WORK_TOOLS.filter(name => agent.ctx.tools.get(name, parent))` 再 `restrict({ allow })`，并加 guard：工单结束收回工具。
- `tools.restrict()` 语义：`node_modules/@deepseek-ai/dsh-tools/lib/index.js:2888-2907`——allow/deny 是全局/继承层面具；**未知工具名抛异常**，且只能影响继承层，不能把自己 scope 注册的工具去掉（`:665-682` 注释、`:2957-2982` `view()`）。

### 第三层：团队 deny 矩阵（只能减）

- `src/app/team.ts:36-53,199-226`：`TeamToolsPolicy` 只有 `deny: string[]`；`availableTools()`（`:391-410`）取 preset 继承的全局工具，`updateTools()` 校验名字后写 deny。
- API：`src/app/api.ts:32-35`、`src/app/http.ts:189-196`，产物 `lib/index.js:9311-9314` `PUT/POST team/:id/tools` 只接 `deny`。
- 客户端：`src/client/team.tsx` 的设置表；`orchestrator_team_report` 在成员自己的 scope，强制不可 deny。

## 2. 两名“消失的工具”的真实注册名（关键修正）

- **argo MCP**：公开名是 `mcp__<serverName>__<rawName>`（`dsh-mcp-client/lib/index.js:440-441,481,519`），即用 `mcp__argo__argo_search` 注册，**不是** `argo_search`。之前拟往 allow 加裸名 `argo_search` 会在 `restrict()` 的 unknown-global 校验（`dsh-tools/lib/index.js:2904-2907`）抛错，导致主控绑定失败。
- **mnemon**：`dsh-mnemon/lib/index.js:17975-18025` 注册 16 个 `mnemon_*`；`reconcile()`（`:17989-18001`）在 Source 未 ready 时注销整组工具，这是历史上工具数在 0/3/17 之间跳动的原因。
- `remoteAccess: read-only` 不禁用 host 工具：只管远端管理面（`index.js:20034,20405`）。
- 主控 watermark：`C:\Users\xiao\.mnemon\state\idle-review\d3ee0555...json` 显示 `attempts=200`（旧版遗留），当前 `maxPerSession=20`（`dsh-mnemon/lib/index.js:629,13376-13389`）；`persistWatermark: true` 会一直保留该计数。这是 idleReview 即使恢复工具也可能仍不跑的独立原因——**未在本轮在线复核，标注为高可信但未最终拍板**。

## 3. 用户问题 1：设置页有没有「完整插件」模式？

**有插件管理，没有工具集管理。**

- 侧栏「插件」页（Plugin Manager）：`@deepseek-ai/dsh-client-ui-plugin-manager`，`lib/client.js` 文案 `panel:'插件' / intro:'安装、启用和配置插件'`，支持 `enableToggle / failedEnable / failedDisable / failedRowEnable / failedRowDisable`，即**安装/启用/停用插件与单个插件行**；说明「内置插件列表及运行状态可在「设置 → 内置插件」中查看」。
- 设置 → 内置插件：`@deepseek-ai/dsh-client-ui-settings-plugin-inventory`，`lib/client.js` 有 `agentPresets` 选择器和「来自 xxx preset / 启用 / 条件启用 / 预设中启用」标签；**只读清单**，没有编辑工具或改 preset 的入口。
- 设置 → Agent presets：`@deepseek-ai/dsh-client-ui-agent-preset`，`lib/client.js` 有 `setDefault` 与 `view:'View configuration'`（查看配置）；未见编辑 `plugins:`/`tools:` 的控件（本轮未在浏览器逐页点验，标为**未核实全量**，但源码未见写工具调用）。
- 结论：**没有**像“给主控/成员勾选 mnemon/argo 工具”的界面；插件开关 ≠ 工具授权。

## 4. 三种「完全可控」方案

### A. allow 改成配置 + 设置页可编辑（推荐）

- 做法：在 `src/deployment.ts` 的 `Config` 增加角色工具配置（如 `orchestratorTools.allow` / `workerTools.allow` / 可选 `teammateTools.allow`），默认沿用当前 8/20 项；`src/app/sessions.ts:567,594-602` 改为读配置；在 Superagent 面板增设「角色工具」设置页，勾选可用工具并保存。
- 可行性：`Config` 已有 volatile 机制（`src/deployment.ts:51-87`），字段说明「Volatile fields apply without a restart because … reads the current value」；`machineOf()` 会拒绝未知 key（`:89-94`），新 key 必须进 `Config.dict`。
- 改动范围：本仓库 3–5 个文件（配置 schema、sessions、client 设置页、locales、文档/测试）。**首次上线需构建并重启一次**（宿主加载新 bundle）；之后改配置可望热生效（需实测确认 volatile 更新是否触发 re-decorate）。
- 风险：低-中；不动核心；回滚=还原配置/代码。默认必须保持现状，避免把写权限突然放开。
- 用户怎么改：Superagent 面板 → 设置 → 角色工具；可看到全集与当前 allow，按角色勾选。

### B. 把 deny 矩阵扩成完整 allow/deny

- 现状只能对**成员**做 preset 继承工具的 deny（`src/app/team.ts:36-53,199-226`）。
- 扩展：把策略结构从 `{deny}` 改为 `{mode:'preset'|'custom', allow:[], deny:[]}`，UI 从勾选“禁用”改为“允许/禁止/继承”；`availableTools()` 仍需先拿到全集。
- 局限：①只覆盖 teammate，不覆盖主控；②不能加**未被 preset 继承**的工具，除非先改 `cordis.patch.yml:28-207` 的 `plugins:`；③对 argo 还要处理 `mcp__argo__*` 真名。
- 改动范围：本仓库 host+client+API 多处；需构建 + 重启；配置迁移（旧 deny）。风险中-高。

### C. 给 `dsh-permission-presets` 加“工具维度”

- `profiles/web3080/cordis.patch.yml:325-337`（desktop 同）的 `@deepseek-ai/dsh-permission-presets` 只配置 `sandbox` 与 `approval` 三档；客户端 `@deepseek-ai/dsh-client-ui-permission-presets` 也只有 sandbox 文案，无 tools。
- 要做“工具维度”必须改 DSH 核心包（app.asar 内 `dsh-permission-presets` + UI），不是 superagent 插件能做到；需重启，升级 DSH 会覆盖，**风险最高**，不推荐。

## 5. 推荐

**选 A**，并把 preset 的 `plugins:` 作为“可用工具全集”的来源，UI 只暴露本 profile 真实注册的工具名：

1. 保留当前 8/20 为默认，避免突然扩权；
2. 主控默认只给只读 `mnemon_recall / mnemon_status / mnemon_document_search`；**`mnemon_remember` 写入权默认关**，需在设置页显式打开，并在说明里硬写明：
   > 用户 2026-09-26 规则：反对未经要求主动写记忆。开启写入后，主控仅可为①用户明确给出的纠正/裁决 ②用户明确要求保存的内容写；不写进度、临时状态、一次性日志。用户 2026-12-02「不自动记录也不能让你主动记录，派人修」是本次恢复写入能力的明确授权，但不是无限授权。
3. argo 若放开，用 `mcp__argo__*` 真名，默认可只给 `search/local_search/research/fetch/evidence` 等只读检索；不要凭裸名写 allow。
4. 同步处理 watermark：若给主控工具后 idleReview 仍不跑，按 `maxPerSession` 语义迁移/重置旧 `attempts`（单独小改动，需你和用户拍板）。

## 6. 未核实项

- Agent preset 设置页是否存在可编辑 preset 插件列表的入口（源码未见，未在浏览器逐页点验）。
- volatile 配置变更后是否立刻触发已绑定会话 re-decorate（需隔离实例实测）。
- 主控 watermark `attempts=200` 是否为 11-30 idleReview 停止的唯一原因（离线取证高可信，未在线复核）。
