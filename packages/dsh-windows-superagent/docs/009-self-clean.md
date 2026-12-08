# 009 Self-clean

dsh-windows-superagent cleans up after itself in three places where DSH otherwise keeps state indefinitely: the output a settled background job still holds in its ring, the host process's memory, and the Sessions finished tickets leave in view. Each capability has its own switches; every switch is a plugin configuration key, volatile like the rest of the plugin's configuration, so a saved change applies without a restart. [006 Deployment](006-deployment.md) explains where the plugin configuration lives; [007 Architecture](007-architecture.md) lists the modules.

## Job output ring reclaim

DSH keeps a settled job's unread output until a reader reaches the end of its stream, and trims the ring to `settledRetainBytes` only then (16 KiB by default in `@deepseek-ai/dsh-jobs-local`). A job that settles unread — the common case for a background job whose end the worker already collected — therefore keeps its whole retained tail for as long as its record lives. The reclaimer (`src/app/selfclean/jobs-ring.ts`) subscribes to the job registry's `settled` events for jobs owned by this plugin's Sessions, and a backstop sweep besides, and trims the ring to the configured retention **without moving the model cursor**: a later `job_output` still receives the tail it had not read, marked lossy the same way a DSH terminal read marks it, and the job's result still rides its next read. Unsettled jobs are never touched.

| Key | Default | Meaning |
| --- | ---: | --- |
| `jobsRingEnabled` | `true` | Whether settled jobs of the plugin's own Sessions are reclaimed at all |
| `jobsRingSweepIntervalMs` | `600000` | Interval of the backstop sweep that catches a settlement event the plugin missed, in milliseconds |
| `jobsRingSettledRetainBytes` | `16384` | Bytes a settled job keeps; DSH's own default, raise it only to match a `settledRetainBytes` set on DSH's job registry |
| `jobsRingConsumeUnread` | `false` | Whether a job whose ring cannot be trimmed in place is instead read to its end; that read gives its unread output and its result to no one |

**Risk.** The trim reaches the registry's own record (`LocalJobRegistry`'s `store`), which is not a public DSH API; where a future DSH renames or hides it, the reclaimer skips the job, and only `jobsRingConsumeUnread` turns the skip into a consuming read. A trim can move the ring's oldest retained byte past the model cursor, so the model's next read reports the skipped bytes as lossy — the same outcome as DSH's own terminal read, which is what the retention exists for. **Rollback.** Set `jobsRingEnabled` to `false`; tails already trimmed stay trimmed, exactly as if they had been read to the end.

## Idle restart

`src/app/selfclean/idle-restart.ts` samples the host process's RSS — a plugin runs in the DSH host process, so `process.memoryUsage().rss` is the host's own RSS — once per `sampleIntervalMs`. When it reaches `rssThresholdMB` and every live Session has been idle for `idleGraceMs` — DSH's agents (a non-empty inbox counts as work), the Session controller's rows, running background jobs, and this plugin's own active tickets — the module flushes session persistence, re-checks the synchronous signals once more, and asks the local watchdog to restart the host gracefully: `POST http://127.0.0.1:7899/restart?delay=3&reason=...`. The watchdog owns the restart itself (graceful close, force, relaunch, host-up self-check, all logged by the watchdog); the module never signals, kills, or taskkills a process.

**The default is off.** With `idleRestart.enabled` `false` the module takes the same samples and the same idle checks, but reports a dry run — one warning and a health entry — and never constructs a request. Only an explicit `true` ever calls the watchdog, and both the schema and the module refuse any address other than loopback HTTP. A turn that starts during the persistence flush wins: the request is skipped and the idle clock starts over. A failed request (network error, an HTTP refusal, the watchdog's own 429) is logged, reported in health, and retried only after `failureCooldownMs`; one process sends at most one accepted request, so a watchdog that fails to come back cannot be asked again by the same process.

| Key | Default | Meaning |
| --- | ---: | --- |
| `idleRestart.enabled` | `false` | Off is a dry run: samples and reports only, never the watchdog |
| `idleRestart.rssThresholdMB` | `3072` | Host RSS in MiB at or above which an idle host may be restarted |
| `idleRestart.sampleIntervalMs` | `60000` | How often RSS and the idle state are sampled, in milliseconds |
| `idleRestart.idleGraceMs` | `600000` | How long every live Session must have been idle before the restart, in milliseconds |
| `idleRestart.watchdogUrl` | `http://127.0.0.1:7899` | The local watchdog's control base URL; only loopback HTTP is accepted |
| `idleRestart.failureCooldownMs` | `300000` | How long a failed request waits before it is tried again, in milliseconds |

**Risk.** A restart interrupts every Session on the host, including a person's turn — that is why the default is a dry run, why a restart needs the whole host idle for ten minutes, and why the watchdog's own cooldown applies. The sample is the host process only: memory held by a worker's shell subprocess is outside this threshold. The module trusts `ctx.agents`, `ctx.sessionController`, `ctx.jobs` and the plugin's own active tickets to describe "a turn in progress"; where a profile does not load one of those services, that signal is absent and the remaining ones decide. **Rollback.** Set `idleRestart.enabled` back to `false`; nothing else is needed, because a process that already sent its one request will not send another.

## Session archive

`src/app/selfclean/session-sweep.ts` hides the Sessions a finished ticket leaves in view — its `worker-<ticketId>` Session and, as far as DSH's subagent catalog can list them, its subagent Sessions — through the workspace registry's archive, which only hides a Session from the UI. It hides them as the Engine reports `ticket.ended`, and a periodic back-fill sweep catches what no event delivered (archives missed while the plugin was down, and tickets older than this module). A ticket a person's message resumes has its Sessions shown again first, because an archived Session runs no model step: a hidden worker would otherwise leave the resumed ticket stalled without a word. A Session a person restored from the archive stays in view; only what this module hid is ever shown again.

| Key | Default | Meaning |
| --- | ---: | --- |
| `sessionSweep.enabled` | `true` | Whether the module does anything at all, including the restore path |
| `sessionSweep.archiveOnEnd` | `true` | Hide a ticket's Sessions as the ticket ends; `false` leaves hiding to the sweep |
| `sessionSweep.sweepIntervalMs` | `21600000` | Back-fill sweep interval, in milliseconds (six hours) |
| `sessionSweep.retentionMs` | `86400000` | Grace after a ticket ended before the sweep hides its Sessions, in milliseconds (one day) |

**Risk and limitation.** Archiving hides a Session; it frees no memory, which only the core that created a Session can do, and a hidden Session still occupies its workspace slot. Hiding a Session that is still running is refused and retried by the next sweep, so a person's turn is never silently stopped. An archived Session cannot be opened until it is restored. **Rollback.** Set `sessionSweep.enabled` to `false`; that stops future hiding but does not restore what is already hidden. To restore one, use the workspace sidebar's archive filter (`All conversations (show archived)` or `Only archived`) and its unarchive action, or resume its ticket — the module unarchives its own Sessions when a ticket resumes. Archiving also drops a Session's pin, which restoring does not bring back.

## Where the switches live

All fourteen keys belong to the plugin entry's configuration: the profile's `cordis.patch.yml`, or **Settings → Deployment** / the DeepSeek Harness Plugin Manager after the first start ([006 Deployment](006-deployment.md)). There is no separate client UI switch; the capabilities are host-side and read their configuration at each use.

## Verification

Each capability has a re-runnable unit suite:

```sh
node node_modules/vitest/vitest.mjs run tests/selfclean-jobs-ring.spec.ts tests/selfclean-idle-restart.spec.ts tests/selfclean-session-sweep.spec.ts
```

45 tests pass (12 + 14 + 19). The idle-restart suite includes the default-off proof: with `enabled=false` and RSS over the threshold, the injected fetch is called zero times and only a dry-run warning is recorded; with `enabled=true`, an idle host receives exactly one POST whose `delay` is 3.

The plugin is also started in an isolated profile (a temporary profile on a loopback port with its own data root) before delivery; a healthy start activates dsh-windows-superagent, logs no `did not activate` error, and reaches its setup-pending or ready line.
