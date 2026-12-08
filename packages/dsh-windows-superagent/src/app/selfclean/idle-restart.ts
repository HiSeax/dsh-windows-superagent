/**
 * Restarts an idle DSH host through its local watchdog when the host process's RSS stays above a threshold.
 *
 * `process.memoryUsage().rss` is the RSS of the DSH host itself: a plugin runs in the host's process. The watchdog owns
 * the actual restart (graceful close, force, relaunch, and host-up self-check), so this module never signals or kills a
 * process; it only samples, checks every live Session, flushes persistence, and POSTs to the loopback control API.
 * With `enabled` off it takes exactly the same samples and checks, reports a dry run, and never constructs a request.
 */
import type { Volatile } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import type { HealthEntry } from '../../infra/health.ts'

/** Defaults of the idle restart: off, a 3 GiB threshold, a one-minute sample, a ten-minute idle grace, the loopback watchdog, and a five-minute failure cooldown. */
export const IDLE_RESTART_DEFAULTS = {
  enabled: false,
  rssThresholdMB: 3072,
  sampleIntervalMs: 60_000,
  idleGraceMs: 10 * 60_000,
  watchdogUrl: 'http://127.0.0.1:7899',
  failureCooldownMs: 5 * 60_000,
} as const
/** The defaults under the name every self-clean module exports. */
export const DEFAULTS = IDLE_RESTART_DEFAULTS
/** Seconds the watchdog allows before it closes the host; its own default, and enough for in-flight non-turn I/O to settle. */
export const IDLE_RESTART_DELAY_SECONDS = 3
/** The health entry this module writes; Runtime claims it on the shared `HealthBoard`. */
export const HEALTH_ENTRY = 'idle-restart'
/** Sub-schema for the idle-restart block of the plugin's `Config` (merge as `idleRestart: IdleRestartSchema`). Every field is volatile, so a saved value applies to the next read. */
export const IdleRestartSchema = s.object({
  enabled: s.boolean().default(IDLE_RESTART_DEFAULTS.enabled)
    .description('Whether an idle host whose RSS exceeds the threshold is restarted through the local watchdog; off is a dry run that only reports.').volatile(),
  rssThresholdMB: s.number().min(128).max(65_536).step(1).default(IDLE_RESTART_DEFAULTS.rssThresholdMB)
    .description('Host process RSS, in MiB, at or above which an idle host may be restarted.').volatile(),
  sampleIntervalMs: s.number().min(5_000).max(3_600_000).step(1_000).default(IDLE_RESTART_DEFAULTS.sampleIntervalMs)
    .description('How often the host RSS and its idle state are sampled, in milliseconds.').volatile(),
  idleGraceMs: s.number().min(0).max(86_400_000).step(1_000).default(IDLE_RESTART_DEFAULTS.idleGraceMs)
    .description('How long every live Session must stay idle before an over-threshold host is restarted, in milliseconds.').volatile(),
  watchdogUrl: s.string().pattern(/^http:\/\/127\.0\.0\.1:\d{1,5}$/).default(IDLE_RESTART_DEFAULTS.watchdogUrl)
    .description('Base URL of the local watchdog control API; only a loopback HTTP address is accepted.').volatile(),
  failureCooldownMs: s.number().min(10_000).max(86_400_000).step(1_000).default(IDLE_RESTART_DEFAULTS.failureCooldownMs)
    .description('How long a failed restart request waits before the watchdog is asked again, in milliseconds.').volatile(),
})
/** The volatile block a host `Config` yields for this schema. */
export type IdleRestartSettings = ReturnType<typeof IdleRestartSchema>
/** The live values the module reads, one per Config field, taken at each use. */
export interface IdleRestartConfig {
  readonly enabled: Volatile<boolean>
  readonly rssThresholdMB: Volatile<number>
  readonly sampleIntervalMs: Volatile<number>
  readonly idleGraceMs: Volatile<number>
  readonly watchdogUrl: Volatile<string>
  readonly failureCooldownMs: Volatile<number>
}
/** Read the current values of a volatile idle-restart block, for `IdleRestartHost.config`. */
export const idleRestartConfigOf = (settings: IdleRestartSettings): IdleRestartConfig => ({
  enabled: settings.enabled,
  rssThresholdMB: settings.rssThresholdMB,
  sampleIntervalMs: settings.sampleIntervalMs,
  idleGraceMs: settings.idleGraceMs,
  watchdogUrl: settings.watchdogUrl,
  failureCooldownMs: settings.failureCooldownMs,
})

/** One live DSH Agent: `running` while a turn (or its cancellable pre-step) is active; `pending` counts messages still in its inbox. */
export interface IdleAgent {
  readonly id: string
  readonly status: 'idle' | 'running'
  readonly pending?: number
}
/** One visible Session row from `ctx.sessionController.list()`; `running` mirrors its live Agent. */
export interface IdleSession {
  readonly id: string
  readonly running: boolean
}
/** One DSH background job, which DSH's own host-activity check counts while it is running or stopping. */
export interface IdleJob {
  readonly id: string
  readonly status: string
}
/** The response fields the module reads from the watchdog. */
export interface IdleRestartResponse {
  readonly ok: boolean
  readonly status: number
  text?(): Promise<string>
}
/** A POST-only fetch, injectable so tests never touch the network. */
export type IdleRestartFetch = (url: string, init: { method: 'POST'; signal: AbortSignal }) => Promise<IdleRestartResponse>
/** What the module needs of its host; the Runtime supplies it without this module importing Runtime. */
export interface IdleRestartHost {
  /** Every live Agent in the DSH host, in registration order; taken fresh at each use. */
  agents(): readonly IdleAgent[]
  /** Every visible Session row from the Session controller, when the host exposes it. */
  sessions?(): Promise<readonly IdleSession[]>
  /** DSH's background jobs, when the host exposes its job registry; running or stopping jobs count as work. */
  jobs?(): readonly IdleJob[]
  /** This plugin's tickets with a pending or running Assignment or undelivered Inputs. */
  activeTickets(): readonly string[]
  /** Current RSS of the host process, in bytes. */
  rss(): number
  /** Fetch used for the watchdog request; the Runtime passes `globalThis.fetch`, a test a spy. */
  fetch: IdleRestartFetch
  /** Flush DSH session persistence before the restart request. */
  flush(): Promise<void>
  readonly config: IdleRestartConfig
  readonly health: HealthEntry
  readonly lifetime: AbortSignal
  warn(message: string): void
  info(message: string): void
  /** Injectable clock for tests; defaults to `Date.now`. */
  now?(): number
}

/** Running work that blocks the restart, with a short explanation for the health entry. */
interface Busy { readonly source: 'agents' | 'sessions' | 'jobs' | 'tickets'; readonly detail: string }
const text = (ms: number): string => {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}
/** One status detail from a list of ids, capped so a large registry does not flood the panel. */
const listed = (ids: readonly string[]): string => ids.slice(0, 5).join(', ') + (ids.length > 5 ? ` and ${ids.length - 5} more` : '')

/**
 * Samples the host's RSS and waits for a sustained all-host idle window before asking the watchdog to restart the host.
 *
 * Every signal is re-read for each sample. `agents()` is DSH's own live registry and `sessions()` its Session controller
 * view; `activeTickets()` is this plugin's pending/running Assignment set. If any reports work the idle clock starts
 * over. After the persistence flush the synchronous signals are checked once more immediately before the POST, so a turn
 * that started during the flush wins. A failed request is logged and reported in health, then retried after the configured
 * cooldown rather than on every sample.
 */
export class IdleRestart {
  private timer?: ReturnType<typeof setTimeout>
  private disposed = false
  private idleSince?: number
  private cooldownUntil = 0
  private requested = false
  private dryRunReported = false
  private rssBytes = 0
  private lastFailure = ''
  private samples = 0
  private dryRuns = 0
  private requests = 0
  private failures = 0
  constructor(private readonly host: IdleRestartHost) {}
  /** Schedules the first sample; safe to call twice, and a no-op once the host has stopped. */
  install(): void {
    if (this.disposed || this.timer || this.host.lifetime.aborted) return
    this.schedule()
  }
  /** Stops the sampler; safe to call twice, and safe before `install`. An in-flight sample does not re-arm it. */
  dispose(): void {
    this.disposed = true
    clearTimeout(this.timer)
    this.timer = undefined
  }
  /** What the module has seen since it installed, for diagnostics. */
  stats(): { samples: number; dryRuns: number; requests: number; failures: number; rssMB: number } {
    return { samples: this.samples, dryRuns: this.dryRuns, requests: this.requests, failures: this.failures, rssMB: Math.round(this.rssBytes / 1024 / 1024) }
  }
  /** Takes one sample now, which is also what the timer does; a failure while sampling is logged and never stops the timer. */
  async sample(): Promise<void> {
    if (this.disposed) return
    try { await this.evaluate() } catch (error: unknown) { this.host.warn(`dsh-windows-superagent: sampling host memory failed: ${String(error)}`) }
  }
  private now(): number { return this.host.now?.() ?? Date.now() }
  private schedule(): void {
    if (this.disposed || this.host.lifetime.aborted) return
    const interval = Math.max(1_000, this.host.config.sampleIntervalMs.get())
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.sample().finally(() => { this.schedule() })
    }, interval)
    this.timer.unref?.()
  }
  private async evaluate(): Promise<void> {
    if (this.host.lifetime.aborted) return
    this.samples++
    const at = this.now()
    const rss = Math.max(0, this.host.rss())
    this.rssBytes = rss
    const thresholdMB = this.host.config.rssThresholdMB.get()
    const mb = Math.round(rss / 1024 / 1024)
    if (rss < thresholdMB * 1024 * 1024) {
      this.idleSince = undefined
      this.dryRunReported = false
      this.lastFailure = ''
      this.report('ready', `Host RSS ${mb} MiB is below the ${thresholdMB} MiB threshold`, at)
      return
    }
    const busy = await this.busy()
    if (this.disposed) return
    if (busy) {
      this.idleSince = undefined
      this.dryRunReported = false
      this.report('ready', `Host RSS ${mb} MiB reaches the ${thresholdMB} MiB threshold; not idle: ${busy.detail}`, at)
      return
    }
    this.idleSince ??= at
    const idleFor = at - this.idleSince
    const grace = this.host.config.idleGraceMs.get()
    if (idleFor < grace) {
      this.report('ready', `Host RSS ${mb} MiB reaches the ${thresholdMB} MiB threshold; idle for ${text(idleFor)} of the ${text(grace)} grace period`, at)
      return
    }
    if (this.requested) return
    if (at < this.cooldownUntil) {
      this.report('error', this.lastFailure || `The watchdog request is cooling down for ${text(this.cooldownUntil - at)}`, at)
      return
    }
    if (!this.host.config.enabled.get()) {
      this.dryRun(mb, thresholdMB, idleFor, at)
      return
    }
    try { await this.host.flush() } catch (error: unknown) {
      this.fail(`dsh-windows-superagent: could not flush session persistence before the restart: ${String(error)}`, at)
      return
    }
    if (this.disposed || this.host.lifetime.aborted) return
    // The final synchronous check is the last thing before the request: a turn that started during the flush wins.
    const started = this.busySync()
    if (started) {
      this.idleSince = undefined
      this.dryRunReported = false
      this.report('ready', `Host RSS ${mb} MiB reaches the ${thresholdMB} MiB threshold; work started while preparing the restart: ${started.detail}`, at)
      return
    }
    if (!this.host.config.enabled.get()) {
      this.dryRun(mb, thresholdMB, idleFor, at)
      return
    }
    await this.restart(mb, thresholdMB, idleFor, at)
  }
  /** Reports an eligible host without touching the watchdog: the only effect of auto restart being off. */
  private dryRun(rssMB: number, thresholdMB: number, idleFor: number, at: number): void {
    this.dryRuns++
    if (!this.dryRunReported) {
      this.dryRunReported = true
      this.host.warn(`dsh-windows-superagent: host RSS ${rssMB} MiB reaches the ${thresholdMB} MiB threshold and every Session has been idle for ${text(idleFor)}; auto restart is off, so this is a dry run and the watchdog is not called`)
    }
    this.report('error', `Host RSS ${rssMB} MiB reaches the ${thresholdMB} MiB threshold while idle for ${text(idleFor)}; auto restart is off (dry run)`, at)
  }
  /** The synchronous signals, which can be re-read immediately before a request. */
  private busySync(): Busy | undefined {
    // DSH's own host-activity check counts a non-empty inbox as work too (dsh-desktop-host: hasDesktopActiveTasks).
    const running = this.host.agents().filter(agent => agent.status !== 'idle' || (agent.pending ?? 0) > 0)
    if (running.length) return { source: 'agents', detail: `${running.length} Session(s) running or holding input: ${listed(running.map(agent => agent.id))}` }
    const jobs = this.host.jobs?.().filter(job => job.status === 'running' || job.status === 'stopping') ?? []
    if (jobs.length) return { source: 'jobs', detail: `${jobs.length} background job(s) running: ${listed(jobs.map(job => job.id))}` }
    const tickets = this.host.activeTickets()
    if (tickets.length) return { source: 'tickets', detail: `${tickets.length} active Ticket(s): ${listed(tickets)}` }
    return undefined
  }
  /** All signals, including the Session controller's visible rows when the host exposes them. */
  private async busy(): Promise<Busy | undefined> {
    const sync = this.busySync()
    if (sync) return sync
    if (!this.host.sessions) return undefined
    try {
      const running = (await this.host.sessions()).filter(session => session.running)
      return running.length ? { source: 'sessions', detail: `${running.length} Session(s) running in the Session controller: ${listed(running.map(session => session.id))}` } : undefined
    } catch (error: unknown) {
      // A controller that cannot answer is not evidence of idle: keep the host up rather than restart blind.
      return { source: 'sessions', detail: `the Session controller could not be read: ${String(error)}` }
    }
  }
  private async restart(rssMB: number, thresholdMB: number, idleFor: number, at: number): Promise<void> {
    const base = this.host.config.watchdogUrl.get().replace(/\/+$/, '')
    const reason = `dsh-windows-superagent idle restart: RSS ${rssMB} MiB >= ${thresholdMB} MiB, idle ${text(idleFor)}`
    let url: string
    try {
      const parsed = new URL(`/restart?delay=${IDLE_RESTART_DELAY_SECONDS}&reason=${encodeURIComponent(reason)}`, base)
      // The schema admits only the loopback watchdog; the module refuses anything else even if a host bypasses the schema.
      if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1') throw new Error(`the watchdog address ${base} is not loopback HTTP`)
      url = parsed.toString()
    } catch (error: unknown) {
      this.fail(`dsh-windows-superagent: refusing the watchdog request: ${String(error)}`, at)
      return
    }
    this.requests++
    const controller = new AbortController()
    const timeout = setTimeout(() => { controller.abort() }, 10_000)
    timeout.unref?.()
    let response: IdleRestartResponse
    try {
      response = await this.host.fetch(url, { method: 'POST', signal: controller.signal })
    } catch (error: unknown) {
      this.fail(`dsh-windows-superagent: could not reach the watchdog at ${base}: ${String(error)}`, at)
      return
    } finally {
      clearTimeout(timeout)
    }
    if (response.ok) {
      this.requested = true
      this.host.info(`dsh-windows-superagent: the watchdog accepted the idle restart (HTTP ${response.status}); the host will restart`)
      this.report('starting', `The watchdog accepted the idle restart (HTTP ${response.status}); the host is restarting`, at)
      return
    }
    const body = response.text ? (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200) : ''
    this.fail(`dsh-windows-superagent: the watchdog refused the idle restart (HTTP ${response.status}${body ? `: ${body}` : ''})`, at)
  }
  private fail(message: string, at: number): void {
    this.failures++
    this.lastFailure = message
    const cooldown = this.host.config.failureCooldownMs.get()
    this.cooldownUntil = at + cooldown
    this.host.warn(message)
    this.report('error', `${message}; retrying in ${text(cooldown)}`, at)
  }
  private report(state: 'starting' | 'ready' | 'paused' | 'error', detail: string, at: number): void {
    this.host.health.set({ state, detail: detail.replace(/\s+/g, ' ').slice(0, 500), at: new Date(at).toISOString() })
  }
}
