# dsh-windows-superagent 0.4.0 更新公告

发布日期：2026-12-28（适用 DSH 0.4.0-alpha.1）

这次发布把实际运行在 DSH 0.4 上的 superagent 源码正式迁回 release 仓库，同时保留 0.3.0 之后只在 release 分支上的修复。看板的 DSH 0.4 适配也随本仓库发布；本次 GitHub Release 的资产只有 `dsh-windows-superagent-0.4.0.tgz`。

## 你会感觉到的变化

1. **可以在 DSH 0.4.0-alpha.1 上安装和启动**
   - superagent 的模型目录改用 DSH 0.4 的 LLM registry，插件入口、session 读取与工具接口按 0.4 API 适配。
   - 依赖与 peer 范围对齐 DSH 0.4.0-alpha.1（`engines.dsh: ^0.4.0-alpha.1`）。
   - 需要 Node.js 22.19+ 或 24+。DSH 0.2／0.3 不再支持这个包版本。

2. **更可靠的看板与出站状态**
   - superagent 启动后把实际 board API 地址写到 `<stateDir>/board-endpoint.json`，各实例自己分配 loopback 端口。看板会读取本实例的地址，不会串到生产端口。
   - board token 保护的只读 `GET /health` 只返回 `weixin-poll`、`weixin-send`、`reply` 三块状态，供看门狗在没有 DSH launch token 时判断出站是否失败。
   - `orchestrator_reply` 遇到 `status=pending` 时明确返回 `delivered: false`、重试次数和上次错误，不再把排队当作已送达。

3. **此前只在 release 分支上的修复没有丢**
   - 微信推送窗口关闭：`ret=-2 errcode=0 prepare failed` 会按 30→60 分钟退避保留在队列里，对方再发消息会立即唤醒该会话的待发回复。
   - 心跳每轮会主动收口已经失效的失败／待人工工单，不让「待人工」无限堆积。
   - 关闭流程有 4 秒预算，并给 session flush 留 800ms；主控与成员交接报告仍会及时送入主会话；成员及其子代理看不到／不能调用 mnemon 记忆工具；主控在晚加载工具出现后重新计算工具白名单。
   - 保留 12 月 20 日的 rev-15 主控／成员提示词与 12 月 19 日的看板更新；本轮只把主控中文提示词里一个英文遗留词 `member` 改为「成员」，并修正相应哈希测试。

4. **看板（DSH 0.4 内置侧栏）**
   - 使用 DSH 0.4 的 `sidebar.panellist` 与 `main` 槽位注册看板入口；「开始」页 guide 与右侧看板页签仍可用，顶部悬浮入口已移除。
   - 刷新轮询不重建成员卡，蓝鲸装饰与透明叠放保留；刷新不会打断动画。

## 升级注意

- 在 profile 中把 superagent 升级到本版本（tarball 或源码 link），确认 profile 的 `cordis.patch.yml` 有 `stateDir`，然后重启 DeepSeek Harness 使其生效。
- 0.4 源码移植的冲突取舍与验证记录见仓库发布工单报告；测试在本机 Windows 上为 1442 passed / 24 skipped / 0 failed（24 条为依赖 tmux／Python 服务脚本、POSIX shell 执行 `#!/bin/sh` 脚本或 chmod 权限位的环境专用用例，见 `WINDOWS-ADAPT.md`）。
- 本次没有把 board 合入版随 0.4.0 发布；board 合并版作为独立本地候选分支和 tgz 验证，是否另发版本由用户决定。

完整逐项变更见根目录 `CHANGELOG.md` 的 0.4.0 条目。
