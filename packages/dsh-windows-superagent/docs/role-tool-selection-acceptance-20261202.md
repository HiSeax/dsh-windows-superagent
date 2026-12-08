# 角色工具全可选：补齐 G1-B/G3 后的最终隔离验收（2026-12-02）

- 代码提交：`ab2f393`（`feat(tools): add user-selectable role tool allow lists`）
- 隔离根：`C:\Users\xiao\dsh-isolated\toolfull-20261202`
- 全量 profile：`profiles\toolfull-all`，端口 `18084`，数据 `state-g1b`
- 生产 desktop PID `45104`、3080 PID `21280`：**未重启、未写 profile**
- 本报告是重启前最终证据；生产 G7 只能在主控重启后执行

## 一、G1-B 全量第三方副本：PASS

- desktop bundles 15 / isolated bundles 15，顺序一致，missing=[]、extra=[]
- dependencies 18/18；除 `dsh-windows-superagent → C:/Projects/superagent` 外，其余 link 目标均在隔离根 `vendor/` 内
- `dsh --profile toolfull-all --dump-config` 在隔离 `DSH_HOME` 下 exit 0，stderr 0
- 启动日志 `g1/instance-3.log` / `instance-3.err.log`：err 文件 0 字节；`did not activate`、`SyntaxError`、`Cannot use import`、`Failed to load plugins`、`ERR_MODULE_NOT_FOUND`、`failed to import` 均为 0
- 第三方 client entries：14/14 可见
  - better-sidebar、dshmarket、dsh-files、model-usage、context、dream-skin、mnemon、agent-outputs-reader、superagent、board
  - mnemon 的 runtime / documents / memory-spaces / skills 四个 source
- 四个 server-only bundle：argo-web-provider、cloakbrowser、scrapling、loop-command；无 warning/failed import，插件面板均列出
- 隔离安全排除：`weixin`/`feishu`/`github` Source 因生产凭据/状态不启用；`local` Source 已启用并使用隔离 stateDir。全量 bundle 装载不受影响
- 证据：`g1b-final.json`、`g1b-acceptance.json`、`probe/entries-final.json`、`g1/plugins-panel.json`、`g1/dump-config.json`

## 二、G3 性质判断与修复：门脚本 bug，已修

### 性质

不是产物错误：

- `src/client/index.tsx` 确实导出 `inject`、`apply`
- `lib/client.js` entry id 正确为 `dsh-windows-superagent`，末尾为
  `exports.apply = apply; exports.inject = inject; return module.exports;`
- 旧门脚本的 `returnKeys()` 用全文件 `lastIndexOf('return {')`，抓到内层 React helper 的 `return { data, error, reload, earlier }`，因此误报 `bundleNames=[data,error,reload,earlier]`

### 修法

修改 `C:\Users\xiao\.dsh\skills\dsh-plugin-acceptance\scripts\check-exports.mjs`（原文件备份为 `check-exports.mjs.bak-20261202-g3`）：

1. 按 `--expect-entry` 定位 `__ModuleLoader__.load` 块及 factory body
2. factory 顶层解析 `exports.X =` 与 `exports["X"] =`，支持 `return module.exports`
3. 保留旧 `return { ... }`；composite bundle 按 entry id 选择，多块无 entry 时 fail closed
4. served 模式支持 `binding=exact` 或 `binding=embedded`：DSH `/plugins/??...` 是 composite，本地 bundle 必须作为完整字节子串出现
5. selftest 增加 factory 形态、composite 选择、错误 entry、embedded/exact/missing 绑定正负样本

skill 版本升至 `2.1.1`，changelog 已记录；`--inject-check` 等其他模式代码未改。

### 结果

| 命令 | 结果 |
|---|---|
| `check-exports --selftest` | `SELFTEST_OK` exit 0 |
| `--src .../src/client/index.tsx --bundle .../lib/client.js --expect-entry dsh-windows-superagent` | `srcNames=[apply,inject]`、`bundleNames=[apply,inject]`、`EXPORT_SET_OK` exit 0 |
| `--served-url <actual 18084 combo> --bundle local --cookie-file ...` | `binding=embedded`、`SERVED_OK` exit 0 |
| `--inject-check served.js` | `INJECT_OK` exit 0 |
| 删除 `exports.apply` 的负向样本 | `EXPORT_SET_MISMATCH` exit 1 |
| 错误 entry id 的负向样本 | `NO_RETURN_OBJECT` / `EXPORT_SET_MISMATCH` exit 1 |

证据：`g3-final/served.log`、`exports.log`、`inject.log`、`negative.log`、`selftest.log`、`bundle.sha`、`g3-final/served.js`

## 三、G1–G7 逐门

| 门 | 结果 | 关键证据 |
|---|---|---|
| G1 隔离 | PASS | 全量 15 bundles，`127.0.0.1:18084`，`GATE1_OK`；`g1/g1-after-restart.log` |
| G1-B 全量插件 | PASS | 15/15 bundle、14/14 client entries、4/4 server-only 无 warning；`g1b-final.json` |
| G2 Web UI | PASS | consoleError 0、pageError 0、requestFailed 0、unhandled 0、dialogs 0；baseline 全 0；`g2/web-errors-final2.json` |
| G3 产物/导出/注入 | PASS | `EXPORT_SET_OK`、`SERVED_OK(binding=embedded)`、`INJECT_OK`、负向 exit 1、`SELFTEST_OK` |
| G4 功能 E2E | PASS | 默认 8/20；保存前 argo/mnemon_remember 不可见；保存后 surface 8→11；`g4-final/api-e2e.json`；`g4-final/role-tools.png` |
| G5 构建/门禁 | PASS | `gate5-build` typecheck exit 0、build exit 0；新增 5 个测试文件 26/26 通过 |
| G6 回滚契约 | PASS | hostUp=true、last-good head=9b96bf2、恢复演练 exit 0；`g6/g6.log` |
| G7 上线后复核 | **隔离预演 PASS；生产待主控重启** | 授权记录 `g7/authorization.json`；18084 重启后 G1/G2/G3/G4 均通过；生产 G7 未执行 |

### G7 的边界

G7 的定义就是“重启后复核”，**在重启前不可能正式为绿**。目前：

- 用户已授权重启（2026-12-02，原话见 `g7/authorization.json`）
- 主控将执行重启；本 agent 未自行重启
- 隔离 18084 已做一次真实重启预演，重启后 G1/G2/G3/G4 全过，证明重启路径可用
- 生产重启后仍需按 G7 对 desktop 逐项复跑；G7 不能提前标记为 pass

## 四、G4 细节

- 默认：orchestrator 8 / worker 20
- 保存前：`mcp__argo__argo_search`、`mnemon_remember` 不在 surface
- 保存后：`mcp__argo__argo_search`、`mnemon_recall`、`mnemon_remember` 可见；surface 8→11
- 角色工具页：141 个可切换项；主控 11、成员 23 勾选；强制 `orchestrator_team_report` 1 项；argo 真名和写入约束可见
- 说明：worker 没有真实 ticket 可唤醒，worker live surface 仍由单元测试覆盖；G4 live surface 是主控 Session。保存后已把隔离 profile 重置回 8/20，未改变产品默认

## 五、构建与测试

- `pnpm typecheck`：exit 0
- `pnpm build`：exit 0
- 新增测试：`tool-policy` 6、`tool-policy-service` 5、`panel-role-tools` 7、`http` 新路由、`bundle-patch` 3；本次最终 5 个文件 26/26 通过
- 全量测试仍为基线 `48 failed | 1384 passed`（Windows baseline），`panel-settings` 的 `repositoryPath` 失败在改动前 worktree 同样复现，非本次引入

## 六、结论与重启

**G1–G6 全绿；G3/G1-B 不再 degraded；G7 已做隔离重启预演，生产 G7 待主控执行。**

代码未改、默认未改（8/20）、未 push、未删文件、生产 profile/宿主未动。隔离实例 `18083/18084/18085/18086` 已停止；证据保留在上述 run 目录。

**可重启生产宿主一次；重启后请按 G7 复核，再确认上线。**
