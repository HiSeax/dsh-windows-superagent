<p align="center"><strong>简体中文</strong> | <a href="README.en.md">English</a></p>

<div align="center">
  <img src="docs/assets/readme-hero.zh.png" alt="dsh-windows-superagent — 把活干完，少占你的注意力" width="100%">
</div>

<p align="center">
  <a href="https://github.com/HiSeax/dsh-windows-superagent/releases/tag/v0.4.1"><img alt="version v0.4.1" src="https://img.shields.io/badge/version-v0.4.1-1f6feb?style=flat-square"></a>
  <a href="#测试与兼容性"><img alt="DSH ^0.4.0-alpha.1, tested on 0.4.0-rc.1" src="https://img.shields.io/badge/DSH-%5E0.4.0--alpha.1%20%C2%B7%20rc.1%20tested-2da44e?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-3fb950?style=flat-square"></a>
  <a href="https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/data/plugins/HiSeax__dsh-windows-superagent--packages-dsh-windows-superagent.yml"><img alt="listed in awesome-dsh-plugin" src="https://img.shields.io/badge/awesome--dsh--plugin-listed-ff9f1c?style=flat-square"></a>
</p>

<p align="center"><a href="#安装">安装</a> · <a href="#截图">截图</a> · <a href="#核心流程一条消息进来它做五件事">核心流程</a> · <a href="#安全边界">安全边界</a> · <a href="CHANGELOG.md">更新日志</a></p>

> **研究原型 · 非 DeepSeek 官方产品 · MIT。** 由日常开发工作与编码 agent 共同产出，用前请自评。

---

**dsh-windows-superagent** 是跑在 Windows + [DeepSeek Harness](https://www.deepseek.com/en/harness/) 上的第三方插件：一个**以工单为单位的主动式编码团队**。一条消息进来，它做五件事——`Source → Eval → Ticket → Executor → Report`。授权范围内才动手；有结果，或确实需要人时才说话。0.4.1 起，看板已并入同一个包：安装一个插件，同时得到 `Superagent` 与 `看板` 两个入口。

> 大多数人用 DeepSeek：聊天、写代码、查资料。这个插件，**它能替你把活干完**——并且**尽可能少占人的注意力**。毕竟，注意力是最宝贵的资产。

## 亮点：宣传片里的几句话，产品里的几件事

| 一句话 | 在产品里是什么 |
| --- | --- |
| **把活干完。** | 派一个活，它开一张**工单**：独立会话、独立目录、Mandate 与线程订阅。做完了，**结果回到你问的地方**。 |
| **只跟主控交流。** | 成员不直接找你：主控统一派活、统一汇总。成员交活，主控**立刻知道**——完成 / 需要你决定会 steer 进主控当前回合，普通进度照常 queue。 |
| **先观察，再自动。** | 接单有分寸：`off` / `observe`（默认，只记 would-accept）/ `auto`（命中规则才开工）。 |
| **谁在干 · 卡在哪 · 该谁介入。** | 侧边看板一眼看清：主控居中，团队左右分列；工单三列并排，各自翻页。 |
| **你从哪儿问，都行。** | 微信 iLink Bot 扫码直连、GitHub（可选，本地 git 兜底）、飞书、本地 DSH 会话。**结果，都回到你问的那一处。** |
| **Windows 原生。** | 不用 WSL，不要 tmux，不闪黑框：盘符 / UNC / PATHEXT / `pwsh` / `windowsHide` / PID 身份核验。 |
| **能碰什么，自己勾。** | 设置 → 角色工具：主控与成员的工具逐项勾选，默认不扩权；强制回报工具始终保留。 |
| **看门狗（可选工具）。** | 日志超过 **30 MiB** 才裁，只裁历史、当前上下文不动；改后三层校验，失败自动从 `.bak` 回滚。随仓库 `tools/` 提供，需自行部署。 |

## 核心流程：一条消息进来，它做五件事

| 步骤 | 一句话 |
| --- | --- |
| **Source** | 听见你在哪问——GitHub、飞书、微信、本地 DSH 会话 |
| **Eval** | 先判断：该不该动。准入表 + Policy 闸门；只有明确请求，或命中规则，才放行 |
| **Ticket** | 该动，就开一张工单：独立会话、独立目录、Mandate、线程订阅，一次原子落地 |
| **Executor** | 派给成员，各干各的活：worker 会话可再拆分成员；所有成员只向主控汇报 |
| **Report** | 有结果，回你问的地方：确认 / 答复 / 结果 / 需要关注；不是每条消息都值得开口 |

- **Eval**：在名单上且点名 agent = 显式请求；其他消息走准入表与 accept 模式。
- **工单**：独立会话（`worker-<ticketId>`）与目录；只有人能定的事标 `blocked`。
- **回报**：确认 / 答复 / 结果 / 需要关注——每条都由规则授权。细节见 [`docs/concepts.md`](docs/concepts.md)。

## 截图

看板图为 **0.4.1 包内 `assets/board/` 页面 + 隔离本地合成数据演示端点**的截图（headless Chrome，不连接正式 DSH，也不使用真实 profile / `stateDir`；9 位虚构成员 + 主控、26 张虚构工单，无真实数据；团队图加了标题版式）。微信与 Grill 为**合成演示画面**（脱敏重绘，非真实微信界面），不含真实聊天、账号、密钥或内部路径。**点击任一张图片可看 1600×1000 原图。**

| 看板 · 总览 | 看板 · 团队 |
| :---: | :---: |
| [![看板总览：9 位成员、主控与三列工单](docs/screenshots/readme/board-overview.webp)](docs/screenshots/readme/board-overview.webp) | [![团队：主控居中、左右分列](docs/screenshots/readme/board-teammates.webp)](docs/screenshots/readme/board-teammates.webp) |
| **谁在干、卡在哪、该谁介入。**<br>9 位成员 + 主控；26 张工单按 7 / 11 / 8 分列，列内翻页。 | **主控居中，左右分列。**<br>每张卡都有角色、状态与当前工单。 |
| **看板 · 工单详情** | **看板 · 待人工** |
| [![工单详情：状态、负责人、授权范围](docs/screenshots/readme/board-ticket-card.webp)](docs/screenshots/readme/board-ticket-card.webp) | [![待人工列：阻塞工单列表](docs/screenshots/readme/board-needs-person.webp)](docs/screenshots/readme/board-needs-person.webp) |
| **工单详情，不用翻聊天记录。**<br>状态、负责人、更新时间、工单 ID 与授权范围都在卡里。 | **哪些事需要人，一眼找到。**<br>「待人工」单独成列；图示为阻塞项，待审 / 失败也归入此列。 |

| 微信通道 · 演示画面 | Grill 选择卡 · 演示画面 |
| :---: | :---: |
| [![微信通道：你从哪儿问，都行](docs/screenshots/readme/weixin-channel-demo.webp)](docs/screenshots/readme/weixin-channel-demo.webp) | [![Grill 选择卡：问清楚，再开工](docs/screenshots/readme/grill-question-card.webp)](docs/screenshots/readme/grill-question-card.webp) |
| **你从哪儿问，都行。**<br>微信扫码直连；结果，都回到你问的那一处。合成对话，非真实微信界面。 | **问清楚，再开工。**<br>推荐项排第一，可自由输入、可跳过；点选后回答直接回到主控本轮。 |

## 安装

前置：**Windows + DSH 0.4+**（`engines.dsh ^0.4.0-alpha.1`；**已在 DSH 0.4.0-rc.1 实测**）、Node.js `^22.19.0 || >=24.0.0`。

### 方式一：DSH 插件市场（推荐）

打开 DSH 的 **插件 → 插件市场**，搜索 **`dsh-windows-superagent`** 并安装。已收录于 [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/data/plugins/HiSeax__dsh-windows-superagent--packages-dsh-windows-superagent.yml)（[PR #27407](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/27407)，已合并；收录条目的 tarball 指向 v0.4.1）。

### 方式二：官方 Release tgz

[v0.4.1 Release](https://github.com/HiSeax/dsh-windows-superagent/releases/tag/v0.4.1) 的资产 [`dsh-windows-superagent-0.4.1.tgz`](https://github.com/HiSeax/dsh-windows-superagent/releases/download/v0.4.1/dsh-windows-superagent-0.4.1.tgz)（478,255 B）<br>
**SHA-256：`0ce9ff50150d7234c868dc09fba3ef4e71988c3e8107cdbfacbd996efd1e6f38`**

```powershell
$tgz = "$env:TEMP\dsh-windows-superagent-0.4.1.tgz"
Invoke-WebRequest "https://github.com/HiSeax/dsh-windows-superagent/releases/download/v0.4.1/dsh-windows-superagent-0.4.1.tgz" -OutFile $tgz
(Get-FileHash $tgz -Algorithm SHA256).Hash
# 应为 0CE9FF50150D7234C868DC09FBA3EF4E71988C3E8107CDBFACBD996EFD1E6F38
dsh plugin --profile superagent add $tgz
```

### 从 0.4.0 升级

直接升级到 0.4.1 即可，配置与 `stateDir` 数据不变。若此前另外装过旧的 `dsh-windows-superagent-board`：先 `dsh plugin --profile <profile> remove dsh-windows-superagent-board`，再删掉 profile 的 `cordis.patch.yml` 里手写的 `- id: superagent-board` 行。**0.4.1 起不要同时装旧看板包**——看板已内置。详见 [0.4.1 更新公告](docs/RELEASE-NOTES-0.4.1.md)。

## 快速上手

1. 按上面任一方式安装 `dsh-windows-superagent`（只需这一个包）。
2. 在 `<DSH_HOME>\profiles\<profile>\cordis.patch.yml` 的 `dsh-windows-superagent` 配置里填 `stateDir`：**必填，必须是绝对 Windows 路径**。
3. 按 DSH 提示重载 / 重启后，侧栏会出现「Superagent」与「看板」；看板页面在 `/superagent-board/`。
4. 想让某个通道接活：启用对应 Source、把发送者加入 **Policy → allowed**，并先留在默认的 `observe` 看清楚，再切 `auto`。

更多：[SETUP.md](SETUP.md) · [挂载示例](examples/profiles/desktop/cordis.patch.example.yml) · [端到端演示](examples/walkthrough.md)

## 安全边界

- **默认不接任何入站消息（default closed）**。新装只启用 `github` Source（其 allowed 默认为空）；`weixin` / `feishu` / `local` 三个 Source 随包 `disabled: true`；所有 Source 的 allow-list 默认空；accept 模式默认 `observe`——只记录 would-accept，不接单。全新安装不会有任何通道消息驱动工作。
- **先观察，再自动。** 显式请求在每种模式都可用；主动接单要求至少命中一条规则。**Superagent 主面板的「评估 / Eval」页**可回看每次评估与「本会接单」的 observe 记录。
- **授权范围内才动手。** 每个工单带 Mandate（授权范围）和线程订阅；成员只向主控汇报；只有人能定的事标 `blocked`。
- **Windows 命令隔离的已知边界。** worker 以你的 OS 用户身份执行命令；`blockedCommands` 在 Windows 上对 worker **不生效**。命令隔离重要时，用专用 OS 账户 + agent 自己的 GitHub 账户（见 [WINDOWS-ADAPT.md](packages/dsh-windows-superagent/WINDOWS-ADAPT.md)）。
- **研究原型。** 可能有 bug，代码风格未必一致；不是 DeepSeek 官方产品，DSH 是独立产品、不包含在本仓库。

### 适用 / 不适用

**适合**：一个仓库一个团队；已有你常用的通道；要开分支、开 PR 并把结果回在原对话；愿意先 `observe` 再 `auto`；Windows + DSH 0.4+。<br>
**不适合**：想要打磨好的成品；跨多仓库编排；不能接受 worker 以你的 OS 用户身份执行命令。

### 依赖边界与卸载

本插件**不修改任何 DSH 官方文件**，只通过 profile 的 `cordis.patch.yml`、profile 的 `node_modules` junction 以及 Settings/profile 中的值接入。卸载：`dsh plugin --profile <profile> remove dsh-windows-superagent`，再清理 profile 中为它添加的 insert/config 行；如果该 profile 只为它而建，可按需删除 profile 目录。DSH 官方安装本身不会被改动。

## 架构

```
消息 ──► Source ──► Eval（Policy 闸门）──► Ticket ──► Executor 会话 ──► Report / Reply
                      │                                  └─ 队友子会话
                      └─ accept 原子落地：Ticket + Mandate + Subscription + Assignment + 确认回复
```

- **你只跟主控交流**：主控派活 → 成员执行 → 成员回报 → 主控汇总。
- **Source**：GitHub、飞书、本地 DSH 会话、微信（iLink Bot）。
- **Policy**：准入表、accept 模式、主动规则、Mandate。
- **更细的设计**：[`docs/concepts.md`](docs/concepts.md) · [`packages/dsh-windows-superagent/docs/002-authorization.md`](packages/dsh-windows-superagent/docs/002-authorization.md)

## 目录结构

```
.
├── README.md / README.en.md / CHANGELOG.md
├── docs/
│   ├── assets/readme-hero.{zh,en}.png       首屏 banner
│   ├── screenshots/readme/*.webp            本页 6 张 16:10 演示图（1600×1000）
│   ├── concepts.md · RELEASE-NOTES-0.4.1.md · …
├── examples/                                  profile 示例 / policy 示例 / walkthrough
├── packages/
│   ├── dsh-windows-superagent/               唯一要装的插件：编排 + 内置看板
│   │   ├── assets/board/                     0.4.1 起随包发运的看板 UI
│   │   ├── src/ · tests/ · docs/             000–008 设计文档与测试
│   │   └── scripts/
│   └── dsh-windows-superagent-board/         0.4.0 及以前的独立旧看板 — 0.4.1 起勿装
└── tools/                                    watchdog / session-log 维护脚本（可选，需自行部署）
```

## 测试与兼容性

| 项 | 值 |
| --- | --- |
| 包 | `dsh-windows-superagent@0.4.1` — 单包（含看板） |
| DSH 兼容 | `engines.dsh: ^0.4.0-alpha.1`；0.4.0-alpha.1 验证，**DSH 0.4.0-rc.1 已实测** |
| Node | `^22.19.0 || >=24.0.0` |
| 自检 | `pnpm --filter dsh-windows-superagent check`（typecheck + vitest + build） |

- 已在本机 DSH 0.4.0-rc.1 的正式实例上运行本版（0.4.1）并验证插件加载正常。
- 部分上游测试在 Windows 上按构造失败（symlink、`chmod`、tmux 型 service-script spec），原因与适配清单见 [`WINDOWS-ADAPT.md`](packages/dsh-windows-superagent/WINDOWS-ADAPT.md)。
- 完整变更：[CHANGELOG.md](CHANGELOG.md) · [0.4.1 更新公告](docs/RELEASE-NOTES-0.4.1.md) · [v0.4.1 GitHub Release](https://github.com/HiSeax/dsh-windows-superagent/releases/tag/v0.4.1)

## 文档与更新

- [SETUP.md](SETUP.md) — 部署与配置
- [docs/concepts.md](docs/concepts.md) — Source → Eval → Ticket → Executor → Report
- [docs/006-deployment.md](packages/dsh-windows-superagent/docs/006-deployment.md) — 通道运维：微信登录、推送窗口、图片、长消息、健康项
- [docs/ops-notes.md](docs/ops-notes.md) — 复制 state、端口与常见运维问题
- [packages/dsh-windows-superagent/docs/](packages/dsh-windows-superagent/docs/) — 000–008 设计文档
- [CHANGELOG.md](CHANGELOG.md) — 全版本变更
- [0.4.1 更新公告](docs/RELEASE-NOTES-0.4.1.md) — 看板并入单包

## 致谢

- [DeepSeek Harness](https://www.deepseek.com/en/harness/) 提供 DSH 平台、Session 运行时与插件 API。
- 上游研究原型的作者，以及早期 Windows 适配工作的参与者：本发布在那些工作与经验之上整理而来。
- 所有试用、提出问题与反馈的人。

## 许可与免责

- **研究原型**，可能有 bug，代码风格未必一致；与任何内部版本都不完全等价。
- **非 DeepSeek 官方产品**；DSH 是另一个独立产品，不包含在本仓库。
- 截图：看板为隔离演示实例的虚构数据；微信与 Grill 为合成演示画面，不含真实数据。
- MIT 许可，见 [LICENSE](LICENSE)。
