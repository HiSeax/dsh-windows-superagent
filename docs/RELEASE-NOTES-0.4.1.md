# dsh-windows-superagent 0.4.1 更新公告

发布日期：2026-12-28（适用 DSH 0.4.0-alpha.1）

这次发布把看板并入 superagent 单包：安装一个 `dsh-windows-superagent` 插件，就同时获得 Superagent 与看板两个入口。0.4.1 包含 v0.4.0 的全部内容，`engines.dsh` 保持 `^0.4.0-alpha.1`，peer 依赖不变。GitHub Release 资产为 `dsh-windows-superagent-0.4.1.tgz`。

## 你会感觉到的变化

1. **一个包、两个入口**
   - 侧栏仍有 `Superagent` 和 `看板` 两个入口。
   - 「开始」页右栏的看板 guide 卡片、右侧看板页签、看板 iframe 与 `/superagent-board/*` API 保留。
   - 看板默认开启，随插件一起启动；无需再单独安装 `dsh-windows-superagent-board`。
2. **单包实现更简单**
   - 看板路由注册在现有 DSH webServer 上，直接读取 superagent 内存里的团队与工单数据，不新增第二个监听端口。
   - 包内新增 `assets/board/` 页面资产；发布包共 46 个文件。
3. **0.4.0 的全部内容都还在**
   - DSH 0.4 API 与模型目录适配、`board-endpoint.json` 与只读 `/health`、pending 回复回执、微信推送窗口重试、心跳收口、有界关闭、成员记忆隔离及 rev12/rev15 提示词等，详见 CHANGELOG 的 0.4.0 条目。

## 从 v0.4.0 升级

- 只装过 v0.4.0 `dsh-windows-superagent` 的 profile：直接将插件升级到 0.4.1，配置与 `stateDir` 数据不变；重启 DeepSeek Harness 后生效。
- **曾另外安装旧 `dsh-windows-superagent-board` 的 profile**：先移除旧包（`dsh plugin --profile <profile> remove dsh-windows-superagent-board`），再删掉 profile 的 `cordis.patch.yml` 里手写的 `- id: superagent-board` 插件行，确认只保留 `dsh-windows-superagent` 后再升级。新旧两套同时启用会重复注册 `/superagent-board` 路由与侧栏入口，可能导致加载失败。
- 使用 tarball 安装时，资产在 <https://github.com/HiSeax/dsh-windows-superagent/releases/download/v0.4.1/dsh-windows-superagent-0.4.1.tgz>。
- 全新安装只需安装 `dsh-windows-superagent` 一个插件，不用再安装 board。

## 兼容性与已知差异

- 依赖：DSH 0.4+（已用 `0.4.0-alpha.1` 验证，`engines.dsh ^0.4.0-alpha.1`），Node.js 22.19+ 或 24+；23 个 peer 依赖不变，无新增 npm 依赖。
- 看板默认开启，没有单独关闭看板的配置开关；禁用/卸载整个 `dsh-windows-superagent` 时两个入口一起停用。
- 旧独立看板的 `/superagent-board/team/action` 还支持 `add` / `message`，合并版仅支持 `update` / `remove`（当前网页只使用这两个）；`/work.json` 保留但返回 `[]`，当前页面不再读取它。

完整逐项变更见根目录 `CHANGELOG.md` 的 0.4.1 条目；技术细节见 `packages/dsh-windows-superagent/docs/007-architecture.md`。
