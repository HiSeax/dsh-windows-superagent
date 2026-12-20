# Watchdog and session maintenance scripts

These files are release copies of the desktop watchdog/session-maintenance work completed on 2026-12-20. They are snapshots for review and deployment; merging this repository does not deploy or change a running host.

| File | What it is |
| --- | --- |
| `desktop-watchdog.ps1` | Supervises the DeepSeek Harness desktop host (loopback-only `POST /restart`), checks plugin liveness, rotates logs, and runs the session-maintenance tick. |
| `session-log-autotruncate.mjs` | Hourly session-log maintenance: truncate only logs above 30 MiB by stubbing non-surface message bodies (no raw 20 MiB tail cut), archive the replaced original events, keep a 7-day `.bak`, and clean old archives/backups. |
| `session-log-autotruncate-hidden.vbs` | Hidden-window launcher used by the watchdog for the Node script (no foreground console). |

## Session maintenance behaviour

- The watchdog ticks session maintenance every 3600 seconds (`DSH_WATCHDOG_SESSION_MAINT_INTERVAL_SEC` overrides it). A pause file or an unfinished run skips the tick; `status.json` records `lastStartAt`, `lastFinishAt`, `lastExitCode`, `lastSummary` and `nextAt` under `sessionMaintenance`.
- `session-log-autotruncate.mjs` writes a machine-readable `status.json` (UTC timestamps, no secrets) into its state directory. The watchdog turns that into a **plain ASCII** `lastSummary` for `desktop-watchdog-status.json`, so the status file stays safe to read and diff.
- Backup cleanup keeps 7 days of `session-truncate` backups; archive cleanup keeps 30 days of archived session logs.
- Truncation is **surface-preserving**: `shrinkPreservingSurface` replays the DSH surface (append/replace operations) and stubs only message bodies that are not on the final surface. Structural, relationship and state events, compaction summaries and the current context nodes are kept byte-identical; the rule version is `2026-12-20-surface-preserving-v2`. The implementation reuses the verified helper from `tmp/diag-provider-20261220/fix-surface-truncate.mjs`.
- Each replacement is followed by an independent post-replace check: re-read the written prefix, run catalog restore + v4 format relationships + store validation with the image-offload projection, and compare the surface signature digest. A failure automatically restores the exact 7-day `.bak` and writes `status=rolled-back` into the manifest. Active append deltas get the same three-layer validation and a combined surface-signature comparison before the swap.

## Deployment and effect

Copy the three files to the target machine and point the watchdog at them with its environment overrides (`DSH_WATCHDOG_SESSION_MAINT_SCRIPT`, `DSH_WATCHDOG_SESSION_MAINT_VBS`, `DSH_WATCHDOG_SESSION_MAINT_STATE`, `DSH_WATCHDOG_SESSION_MAINT_INTERVAL_SEC`). Paths default to this machine's `~/.dsh` directories in the script; change them for another installation. The watchdog process must be restarted to load a changed script. Merely merging this repository does not enable maintenance on any machine.

## Verification without touching a running host

```powershell
node --check tools/session-log-autotruncate.mjs
$errors = $null
[void][System.Management.Automation.Language.Parser]::ParseFile(
  (Resolve-Path tools/desktop-watchdog.ps1), [ref]$null, [ref]$errors)
if ($errors) { $errors | ForEach-Object { Write-Output $_.Message }; exit 1 }
```

The watchdog also supports `-Once -CheckOnly` with `DSH_WATCHDOG_SELFTEST=1` and temporary log/status/alert paths; it never starts or kills the host in that mode.
