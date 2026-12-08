/**
 * Reclaims the output bytes a settled background job of this plugin still holds, and the settled records DSH
 * trims only when a reader reaches the end of the stream.
 */
import type { Volatile } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'

/** DSH's own settled ring retention: `DEFAULT_SETTLED_RETAIN_BYTES` in `@deepseek-ai/dsh-jobs-local`. */
export const DSH_SETTLED_RETAIN_BYTES = 16 * 1024
/** Defaults of the reclaimer: on, a backstop sweep every ten minutes, DSH's own retention, and no consuming reads. */
export const DEFAULTS = {
  enabled: true,
  sweepIntervalMs: 600_000,
  settledRetainBytes: DSH_SETTLED_RETAIN_BYTES,
  consumeUnread: false,
} as const
/** @deprecated Use {@link DEFAULTS}. */
export const JOBS_RING_DEFAULTS = DEFAULTS
/** The reclaimer's keys for the flat plugin `Config`; each is volatile, so a saved value applies to the next read. */
export const JobsRingSchema = s.object({
  jobsRingEnabled: s.boolean().default(DEFAULTS.enabled)
    .description('Whether the plugin frees the output a settled background job of its own Sessions still holds.').volatile(),
  jobsRingSweepIntervalMs: s.number().min(10_000).max(86_400_000).step(1_000).default(DEFAULTS.sweepIntervalMs)
    .description('How often a sweep looks for settled jobs of the plugin that still hold more than their settled retention, in milliseconds.').volatile(),
  jobsRingSettledRetainBytes: s.number().min(1).max(16 * 1024 * 1024).step(1).default(DEFAULTS.settledRetainBytes)
    .description('Bytes a settled job keeps when the plugin frees its ring; raise it to match a `settledRetainBytes` set on DSH\'s job registry.').volatile(),
  jobsRingConsumeUnread: s.boolean().default(DEFAULTS.consumeUnread)
    .description('Whether a job whose unread tail cannot be freed in place is instead read to its end, giving its unread output and its result to no one.').volatile(),
})
export type JobsRingSettings = ReturnType<typeof JobsRingSchema>
/** The live values the reclaimer reads, one per Config key, taken at each use. */
export interface JobsRingConfig {
  readonly enabled: Volatile<boolean>
  readonly sweepIntervalMs: Volatile<number>
  readonly settledRetainBytes: Volatile<number>
  readonly consumeUnread: Volatile<boolean>
}
/** The Config keys the reclaimer reads, as it reads them. */
export const jobsRingConfigOf = (settings: JobsRingSettings): JobsRingConfig => ({
  enabled: settings.jobsRingEnabled,
  sweepIntervalMs: settings.jobsRingSweepIntervalMs,
  settledRetainBytes: settings.jobsRingSettledRetainBytes,
  consumeUnread: settings.jobsRingConsumeUnread,
})

/** The ring facts DSH projects for one job: bytes ever appended, and the oldest byte still retained. */
interface JobView {
  id: string
  owner?: string
  status: string
  output: { total: number; earliest: number }
}
/** What the reclaimer uses of DSH's job registry: the jobs a Session sees, one consuming read, the events, and the records. */
interface Jobs {
  list(caller?: string): readonly JobView[]
  read(id: string, caller?: string): unknown
  readonly events: { subscribe(filter: { owners: 'all' }, listener: (event: { type: string; job?: JobView }) => void): () => void }
}
/** A job's ring, as the registry's own record holds it. */
interface Ring { trim(cap: number): void }
const terminal = (status: string): boolean => status === 'completed' || status === 'killed' || status === 'failed'
/** The bytes one projected job still holds: the window between the oldest retained byte and the end of its stream. */
const held = (job: JobView): number => Math.max(0, job.output.total - job.output.earliest)
/**
 * The registry's own ring for one job, where its implementation keeps its records in reach — DSH's
 * `LocalJobRegistry` holds a `store` of records, each with the `OutputRing` its reads trim. Undefined for any other
 * registry, and for a job it no longer lists.
 */
function ringOf(jobs: Jobs, id: string): Ring | undefined {
  const store = (jobs as { store?: { get?(id: string): unknown } }).store
  const record = store && typeof store.get === 'function' ? store.get(id) as { ring?: Ring } | undefined : undefined
  return typeof record?.ring?.trim === 'function' ? record.ring : undefined
}

/** What the reclaimer needs of its host: which Sessions it may reclaim for, DSH's job registry, and where to report. */
export interface JobsRingHost {
  /** DSH's job registry, or undefined where the composition loads none. */
  jobs(): Jobs | undefined
  /** Whether a job's owner Session is this plugin's, so its output is the plugin's to free. */
  owns(sessionId: string | undefined): boolean
  /** The plugin's Session ids a sweep reads, taken fresh so a worker opened later is covered by the next one. */
  owners(): readonly string[]
  readonly config: JobsRingConfig
  /** Aborted when the plugin stops, which ends the sweep. */
  readonly lifetime: AbortSignal
  /** Where a reclaim that failed is reported. */
  warn(message: string): void
}

/**
 * Frees the output a settled job of the plugin's own Sessions still holds in its ring.
 *
 * DSH trims a settled ring only to the bytes its model cursor has not consumed, and reaches the settled retention
 * again only when a read runs to the end of the stream. A job that settled unread, or whose reader stopped short,
 * therefore keeps its whole retained tail for as long as its record lives. This reclaimer takes the settled event,
 * and a backstop sweep besides, and trims the ring to the configured retention without moving that cursor, so the
 * model still gets the tail it had not read, marked lossy, and the job's result still rides its next read.
 * Where the registry gives no ring to trim it reads the job to its end instead, but only once a person asks for
 * that: the read gives the unread output and the result to no one.
 */
export class JobsRing {
  private unsubscribe?: () => void
  private timer?: ReturnType<typeof setTimeout>
  private jobs = 0
  private bytes = 0
  private skipped = 0
  constructor(private readonly host: JobsRingHost) {}
  /** Subscribes to job events and schedules the backstop sweep. Settled jobs are freed while `enabled` holds. */
  install(): void {
    if (this.unsubscribe || this.timer) return
    const jobs = this.host.jobs()
    if (jobs) this.unsubscribe = jobs.events.subscribe({ owners: 'all' }, event => { this.onEvent(jobs, event) })
    this.schedule()
  }
  /** Unsubscribes and stops the sweep; safe to call twice, and safe before `install`. */
  dispose(): void {
    this.unsubscribe?.()
    this.unsubscribe = undefined
    clearTimeout(this.timer)
    this.timer = undefined
  }
  /** What the reclaimer has freed since it installed: the jobs it trimmed, the bytes over the retention it let go, and the ones it left alone. */
  stats(): { jobs: number; bytes: number; skipped: number } {
    return { jobs: this.jobs, bytes: this.bytes, skipped: this.skipped }
  }
  /** One sweep: every settled job of each of the plugin's Sessions that still holds more than the settled retention. */
  private sweep(): void {
    if (!this.host.config.enabled.get() || this.host.lifetime.aborted) return
    const jobs = this.host.jobs()
    if (!jobs) return
    for (const owner of this.host.owners()) {
      for (const job of jobs.list(owner)) if (job.owner === owner && terminal(job.status)) this.reclaim(jobs, job)
    }
  }
  private onEvent(jobs: Jobs, event: { type: string; job?: JobView }): void {
    const job = event.job
    // Only a settlement leaves a ring above the settled retention: it ends the stream, and its trim kept what the cursor had not consumed.
    if (event.type !== 'settled' || job === undefined || !this.host.config.enabled.get() || !this.host.owns(job.owner)) return
    this.reclaim(jobs, job)
  }
  /** Free one settled job's tail down to the settled retention; false when nothing was freed. */
  private reclaim(jobs: Jobs, job: JobView): boolean {
    const { config } = this.host
    const cap = config.settledRetainBytes.get()
    if (!terminal(job.status) || held(job) <= cap) return false
    const over = held(job) - cap
    try {
      const ring = ringOf(jobs, job.id)
      // The registry's own trim, at the cap its terminal read would use, and with the same effect on a later read.
      if (ring) ring.trim(cap)
      else if (config.consumeUnread.get()) jobs.read(job.id, job.owner)
      else { this.skipped++; return false }
    } catch (error: unknown) {
      this.host.warn(`dsh-windows-superagent: freeing the output of settled job ${job.id} failed: ${String(error)}`)
      return false
    }
    this.jobs++
    this.bytes += over
    return true
  }
  /** Queue the next sweep, at the interval as it reads now, so a saved change takes hold on the next one. */
  private schedule(): void {
    if (this.host.lifetime.aborted) return
    this.timer = setTimeout(() => { this.timer = undefined; this.sweep(); this.schedule() }, this.host.config.sweepIntervalMs.get())
    this.timer.unref?.()
  }
}
