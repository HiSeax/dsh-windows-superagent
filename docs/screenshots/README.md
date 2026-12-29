# Screenshots

## README set (2026-12-29) — `readme/`

The six 16:10 images used by the root READMEs and by
`packages/dsh-windows-superagent/README.md` live in `readme/`. All are 1600×1000
and under 300 KB.

| File | What it shows |
| --- | --- |
| `readme/board-overview.webp` | Board overview: 9 fictional members + lead, 26 fictional tickets, three columns |
| `readme/board-teammates.webp` | Team section: lead centred, members split left and right |
| `readme/board-ticket-card.webp` | Ticket detail opened on a blocked ticket |
| `readme/board-needs-person.webp` | The 待人工 (needs a person) column |
| `readme/weixin-channel-demo.webp` | WeChat channel — synthetic demo panel, not a real WeChat screen |
| `readme/grill-question-card.webp` | Grill question card — synthetic demo panel |

The four board images were captured from the real 0.4.1 shipped board page assets
(`packages/dsh-windows-superagent/assets/board/`), served beside an isolated local
synthetic-data demo endpoint (headless Chrome over 127.0.0.1; no running DSH,
profile or `stateDir` involved). The roster
(Atlas/Nova/Orion/Vega/Lyra/Mira/Juno/Echo/Sage + lead) and tickets (DEMO-101…) are
fictional; no real data, credentials, project names or user paths. The team image
adds a title treatment around that capture.

The WeChat and Grill images are **synthetic demo panels** redrawn for the README
from the real interaction shape; they are labelled 演示画面 on the image and
contain no real chats, accounts, credentials or internal paths.

Hero banners live in `../assets/readme-hero.zh.png` and `../assets/readme-hero.en.png`.

## Older captures (kept for history)

The top-level `*.png` files in this directory are earlier captures kept for
reference and are no longer referenced by the current README. Do not commit real
operator data, real teammate names, or real ticket content here.
