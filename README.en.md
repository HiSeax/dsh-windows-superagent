<p align="center"><a href="README.md">简体中文</a> | <strong>English</strong></p>

<div align="center">
  <img src="docs/assets/readme-hero.en.png" alt="dsh-windows-superagent — Get the work done. Keep your attention." width="100%">
</div>

<p align="center">
  <a href="https://github.com/HiSeax/dsh-windows-superagent/releases/tag/v0.4.1"><img alt="version v0.4.1" src="https://img.shields.io/badge/version-v0.4.1-1f6feb?style=flat-square"></a>
  <a href="#tests-and-compatibility"><img alt="DSH ^0.4.0-alpha.1, tested on 0.4.0-rc.1" src="https://img.shields.io/badge/DSH-%5E0.4.0--alpha.1%20%C2%B7%20rc.1%20tested-2da44e?style=flat-square"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-3fb950?style=flat-square"></a>
  <a href="https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/data/plugins/HiSeax__dsh-windows-superagent--packages-dsh-windows-superagent.yml"><img alt="listed in awesome-dsh-plugin" src="https://img.shields.io/badge/awesome--dsh--plugin-listed-ff9f1c?style=flat-square"></a>
</p>

<p align="center"><a href="#install">Install</a> · <a href="#screenshots">Screenshots</a> · <a href="#how-it-works-one-message-five-steps">How it works</a> · <a href="#safety-boundaries">Safety boundaries</a> · <a href="CHANGELOG.md">Changelog</a></p>

> **Research prototype · not an official DeepSeek product · MIT.** Built in the open from day-to-day development work and coding agents. Review it before use.

---

**dsh-windows-superagent** is a third-party plugin for Windows and [DeepSeek Harness](https://www.deepseek.com/en/harness/): a **ticket-based proactive coding team**. One message arrives and five things happen — `Source → Eval → Ticket → Executor → Report`. It acts only within the granted scope, and speaks only when there is a result or a person is genuinely needed. Since 0.4.1 the board is bundled in the same package: one install gives you both the `Superagent` and **看板 (Board)** entries.

> Most people use DeepSeek to chat, write code and look things up. This plugin is here to **get the work done** — while taking as little of your attention as possible. After all, attention is the most valuable asset.

## Highlights: the film's lines, the product's jobs

| The line | What it is in the product |
| --- | --- |
| **Get the work done.** | One request opens a **ticket** — its own session, directory, Mandate and thread subscription. When the work is done, **the result comes back to where you asked**. |
| **Talk to the main session only.** | Team members do not talk to you directly: the main session dispatches work and gathers the reports. When a member finishes or needs a decision, the main session **knows immediately** — results and decisions steer into its current turn; routine progress queues. |
| **Look first. Then automate.** | Accept modes with judgment: `off` / `observe` (the default — records *would-accept* only) / `auto` (acts only on a matching rule). |
| **Who is working — blocked where — who needs to step in.** | The side board says it at a glance: the lead in the centre, the team split left and right, tickets in three paged columns. |
| **Ask from wherever you work.** | WeChat iLink Bot (QR login), GitHub (optional, local git fallback), Feishu, a local DSH Session. **The result comes back to the same place you asked.** |
| **Windows native.** | No WSL, no tmux, no console flashes: drive/UNC paths, `PATHEXT`, `pwsh`, `windowsHide`, PID identity checks. |
| **Pick what a role can touch.** | Settings → Role tools: per-item tool checkboxes for the main session and for members, no privilege growth by default; the mandatory-report tool always stays on. |
| **Watchdog (optional tool).** | Truncates a session log only above **30 MiB** — non-surface history only, the current context stays intact; three-layer validation with automatic `.bak` rollback. Ships in `tools/`, deploy it yourself. |

## How it works: one message, five steps

| Step | In one line |
| --- | --- |
| **Source** | Hear where you asked — GitHub, Feishu, WeChat, a local DSH Session |
| **Eval** | Decide whether to act: the admission table and the Policy gate admit an explicit request, or a matching rule |
| **Ticket** | If yes, open a ticket: own session, own directory, Mandate, thread subscriptions — accepted atomically |
| **Executor** | Hand it to the team: worker sessions can spawn members; every member reports only to the main session |
| **Report** | Bring the result back: acknowledgment / answer / result / attention — only when a rule allows it |

- **Eval**: a listed person addressing the agent is an explicit request; other messages go through the admission table and the accept mode.
- **Ticket**: its own session (`worker-<ticketId>`) and directory; only a person can settle a `blocked` item.
- **Report**: acknowledgment, answer, result, attention — each enabled by the rule that allows it. See [`docs/concepts.md`](docs/concepts.md).

## Screenshots

The board images are captured from the **actual `assets/board/` page shipped in 0.4.1, fed by an isolated local synthetic-data demo endpoint** (headless Chrome; no live DSH, profile or `stateDir` involved; 9 fictional members + lead, 26 fictional tickets — no real data; the team image has a title treatment). The WeChat and Grill images are **synthetic demo panels** (redrawn, desensitized, not a real WeChat screen) with no real chats, accounts, credentials or internal paths. **Click any image for the 1600×1000 original.**

| Board · Overview | Board · Team |
| :---: | :---: |
| [![Board overview: 9 members, the lead and three ticket columns](docs/screenshots/readme/board-overview.webp)](docs/screenshots/readme/board-overview.webp) | [![Team: lead centred, members split left and right](docs/screenshots/readme/board-teammates.webp)](docs/screenshots/readme/board-teammates.webp) |
| **Who is working, blocked where, who needs to step in.**<br>9 members + lead; 26 tickets in 7 / 11 / 8 columns, paged within each. | **Lead centred, team split left and right.**<br>Every card shows role, state and current ticket. |
| **Board · Ticket detail** | **Board · Needs a person** |
| [![Ticket detail: state, owner, auth scope](docs/screenshots/readme/board-ticket-card.webp)](docs/screenshots/readme/board-ticket-card.webp) | [![Needs a person column: blocked tickets](docs/screenshots/readme/board-needs-person.webp)](docs/screenshots/readme/board-needs-person.webp) |
| **Ticket detail — no transcript archaeology.**<br>State, owner, update time, ticket ID and auth scope are all on the card. | **Find what needs a person at a glance.**<br>The Needs-a-person column covers blocked, in-review and failed work; blocked rows are shown here. |

| WeChat channel · demo panel | Grill question card · demo panel |
| :---: | :---: |
| [![WeChat channel: ask from wherever you work](docs/screenshots/readme/weixin-channel-demo.webp)](docs/screenshots/readme/weixin-channel-demo.webp) | [![Grill question card: ask first, then start](docs/screenshots/readme/grill-question-card.webp)](docs/screenshots/readme/grill-question-card.webp) |
| **Ask from wherever you work.**<br>WeChat via iLink Bot; the result comes back to the same thread. Synthetic dialogue, not a real WeChat screen. | **Ask clearly, then start.**<br>Recommended option first, free input or skip; the pick returns straight to the main session's turn. |

## Install

Requirements: **Windows + DSH 0.4+** (`engines.dsh ^0.4.0-alpha.1`; **tested on DSH 0.4.0-rc.1**), Node.js `^22.19.0 || >=24.0.0`.

### Option 1: DSH plugin marketplace (recommended)

In DSH open **Plugins → Plugin marketplace**, search for **`dsh-windows-superagent`** and install. The listing is in [awesome-dsh-plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/data/plugins/HiSeax__dsh-windows-superagent--packages-dsh-windows-superagent.yml) ([PR #27407](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/27407), merged; its tarball points to v0.4.1).

### Option 2: official release tgz

The asset in the [v0.4.1 release](https://github.com/HiSeax/dsh-windows-superagent/releases/tag/v0.4.1): [`dsh-windows-superagent-0.4.1.tgz`](https://github.com/HiSeax/dsh-windows-superagent/releases/download/v0.4.1/dsh-windows-superagent-0.4.1.tgz) (478,255 B)<br>
**SHA-256: `0ce9ff50150d7234c868dc09fba3ef4e71988c3e8107cdbfacbd996efd1e6f38`**

```powershell
$tgz = "$env:TEMP\dsh-windows-superagent-0.4.1.tgz"
Invoke-WebRequest "https://github.com/HiSeax/dsh-windows-superagent/releases/download/v0.4.1/dsh-windows-superagent-0.4.1.tgz" -OutFile $tgz
(Get-FileHash $tgz -Algorithm SHA256).Hash
# -> 0CE9FF50150D7234C868DC09FBA3EF4E71988C3E8107CDBFACBD996EFD1E6F38
dsh plugin --profile superagent add $tgz
```

### Upgrading from 0.4.0

Upgrade to 0.4.1 directly — configuration and `stateDir` data stay put. If you previously installed the standalone `dsh-windows-superagent-board`: run `dsh plugin --profile <profile> remove dsh-windows-superagent-board` and delete the hand-written `- id: superagent-board` row from the profile's `cordis.patch.yml` first. **Do not install the old board package alongside 0.4.1** — the board is built in. See the [0.4.1 release notes](docs/RELEASE-NOTES-0.4.1.md).

## Quick start

1. Install `dsh-windows-superagent` one of the ways above — this is the only package you need.
2. In `<DSH_HOME>\profiles\<profile>\cordis.patch.yml`, set `stateDir` for the `dsh-windows-superagent` entry: **required, an absolute Windows path**.
3. Reload or restart DSH when prompted; the sidebar shows **Superagent** and **看板** (Board); the board page lives at `/superagent-board/`.
4. To let a channel in: enable its Source, add the sender to **Policy → allowed**, and stay in the default `observe` mode first; switch to `auto` only after reviewing the records.

More: [SETUP.md](SETUP.md) · [profile example](examples/profiles/desktop/cordis.patch.example.yml) · [end-to-end walkthrough](examples/walkthrough.md)

## Safety boundaries

- **Inbound is off by default.** A fresh install only enables the `github` Source (its allowed list starts empty); the `weixin` / `feishu` / `local` Sources ship `disabled: true`; every allow-list starts empty; accept mode defaults to `observe` — it records would-accept and accepts nothing. A fresh install accepts no inbound channel message that drives work.
- **Look before you automate.** Explicit requests work in every mode; a proactive accept needs at least one matching rule. The **Eval view in the Superagent panel** shows every assessment, including what observe would have accepted.
- **Only within the granted scope.** Each ticket carries a Mandate (its scope) and thread subscriptions; members report to the main session; only a person can settle a `blocked` item.
- **Known Windows boundary.** Workers run commands as your OS user, and `blockedCommands` is **not enforced for workers on Windows**. If command isolation matters, use a dedicated OS account plus the agent's own GitHub account (see [WINDOWS-ADAPT.md](packages/dsh-windows-superagent/WINDOWS-ADAPT.md)).
- **Research prototype.** May contain bugs; style and practices may be inconsistent. Not an official DeepSeek product — DSH is a separate product and is not included here.

### Good fit / not a good fit

**Good fit**: one repository and one team; a channel people already use; branches and PRs answered back in the same thread; willing to start in `observe` and move to `auto` after review; Windows + DSH 0.4+.<br>
**Not a good fit**: a polished supported product; multi-repo orchestration; you cannot accept workers running commands as your OS user.

### Dependency boundary and uninstall

This plugin **does not modify any official DSH file**. It attaches only through the profile's `cordis.patch.yml`, a profile `node_modules` junction, and values you set in Settings/profile. To uninstall: `dsh plugin --profile <profile> remove dsh-windows-superagent`, then remove the insert/config rows you added for it; if the profile exists only for this plugin, delete the profile directory if desired. The DSH installation itself stays untouched.

## Architecture

```
message ──► Source ──► Eval (Policy gate) ──► Ticket ──► Executor session ──► Report / Reply
                         │                                  └─ teammate sub-sessions
                         └─ accept, atomically: Ticket + Mandate + Subscription + first Assignment + acknowledgement
```

- **You talk to the main session only**: it dispatches the team, gathers the reports, and answers in one place.
- **Sources**: GitHub, Feishu, a local DSH Session, WeChat (iLink Bot).
- **Policy**: admission table, accept modes, proactive rules, Mandates.
- More: [`docs/concepts.md`](docs/concepts.md) · [`packages/dsh-windows-superagent/docs/002-authorization.md`](packages/dsh-windows-superagent/docs/002-authorization.md)

## Repository layout

```
.
├── README.md / README.en.md / CHANGELOG.md
├── docs/
│   ├── assets/readme-hero.{zh,en}.png         header banners
│   ├── screenshots/readme/*.webp              six 16:10 demo images used here (1600×1000)
│   ├── concepts.md · RELEASE-NOTES-0.4.1.md · …
├── examples/                                   profile example / policy example / walkthrough
├── packages/
│   ├── dsh-windows-superagent/                 the only plugin to install: orchestration + bundled board
│   │   ├── assets/board/                       the board UI bundled since 0.4.1
│   │   ├── src/ · tests/ · docs/               000–008 design docs and tests
│   │   └── scripts/
│   └── dsh-windows-superagent-board/            legacy standalone board (0.4.0 and earlier) — don't install on 0.4.1
└── tools/                                      watchdog / session-log maintenance scripts (optional, deploy yourself)
```

## Tests and compatibility

| Item | Value |
| --- | --- |
| Package | `dsh-windows-superagent@0.4.1` — single package, board included |
| DSH compatibility | `engines.dsh: ^0.4.0-alpha.1`; validated on 0.4.0-alpha.1, **tested on DSH 0.4.0-rc.1** |
| Node | `^22.19.0 || >=24.0.0` |
| Check | `pnpm --filter dsh-windows-superagent check` (typecheck + vitest + build) |

- This 0.4.1 release was exercised in a live DSH 0.4.0-rc.1 host: the plugin loaded and registered correctly.
- Some upstream tests fail on Windows by construction (symlinks, `chmod`, tmux service-script specs); see [`WINDOWS-ADAPT.md`](packages/dsh-windows-superagent/WINDOWS-ADAPT.md).
- Full history: [CHANGELOG.md](CHANGELOG.md) · [0.4.1 release notes](docs/RELEASE-NOTES-0.4.1.md) · [v0.4.1 GitHub Release](https://github.com/HiSeax/dsh-windows-superagent/releases/tag/v0.4.1)

## Docs and updates

- [SETUP.md](SETUP.md) — deployment and configuration
- [docs/concepts.md](docs/concepts.md) — Source → Eval → Ticket → Executor → Report
- [docs/006-deployment.md](packages/dsh-windows-superagent/docs/006-deployment.md) — channel operations: WeChat login, push window, images, long messages, health entries
- [docs/ops-notes.md](docs/ops-notes.md) — copied state, ports and common operations issues
- [packages/dsh-windows-superagent/docs/](packages/dsh-windows-superagent/docs/) — 000–008 design docs
- [CHANGELOG.md](CHANGELOG.md) — full history
- [0.4.1 release notes](docs/RELEASE-NOTES-0.4.1.md) — the board is bundled

## Acknowledgements

- [DeepSeek Harness](https://www.deepseek.com/en/harness/) for the DSH host, Session runtime and plugin APIs.
- The authors of the upstream research prototype and everyone who worked on the early Windows adaptation, on whose work and experience this release is based.
- Everyone who tried it, filed a problem or sent feedback.

## License and disclaimer

- **Research prototype**; may contain bugs; style and practices may be inconsistent; not identical to any internal version.
- **Not an official DeepSeek product**; DSH is a separate product and is not included in this repository.
- Screenshots: the board is an isolated demo instance with fictional data; WeChat and Grill are synthetic demo panels with no real data.
- MIT license — see [LICENSE](LICENSE).
