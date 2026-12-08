/**
 * Session-count self-cleanup: hide (archive) the DSH Sessions a finished ticket leaves in view, and back-fill what an
 * earlier run missed. Archiving only hides a Session — it frees no memory, which needs the core's own disposal.
 */
import s from '@deepseek-ai/schemastery'
import { liveTicket } from '../../core/index.ts'
import type { HealthEntry } from '../../infra/health.ts'
import { record } from '../../kv.ts'
import type { Store } from '../store.ts'

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR
const now = (): string => new Date().toISOString()

/** The Session id the Executor gives a ticket's worker — the same rule as `workerSessionId` (`src/executor/dsh.ts:24`),
 * spelled out here so this module pulls in neither the Executor nor its subprocess and session graph. */
export const workerSession = (ticketId: string): string => `worker-${ticketId}`

/**
 * What this module needs of DSH's workspace registry (`ctx.workspaceRegistry`, `@deepseek-ai/dsh-workspace`).
 * `archivedSessionIds` is the durable registry-global set that hides a Session from every grouping surface; a hidden
 * Session keeps its Workspace accounting slot, and the two mutations are idempotent. `archiveSession` rejects a Session the
 * registry knows neither live nor persisted, and — asked without `stopActivity` — one a provider still reports as running.
 * `unarchiveSession` runs no existence check, so it restores an id whose Session is gone.
 */
export interface WorkspaceArchiving {
  readonly archivedSessionIds: readonly string[]
  archiveSession(sessionId: string, options?: { readonly stopActivity?: boolean }): Promise<void>
  unarchiveSession(sessionId: string): Promise<void>
}

/**
 * The subagent Sessions one worker created, as far as the integrator can reach them: from DSH's subagent catalog
 * (`ctx.subagents.listDescendants(worker)`, `@deepseek-ai/dsh-subagent/src/index.ts:427`), or, where that service or its
 * catalog projection is missing, from the live Sessions' `parentSession` headers. A rejection says nothing could be listed;
 * `SessionSweep` then hides only the worker and reports the ticket as `unreachable`.
 */
export interface SessionLineage {
  descendants(workerSessionId: string): Promise<string[]>
}

/** The host log, as Cordis's `ctx.logger` answers it. */
export interface SessionSweepLogger {
  info(message: string, ...args: unknown[]): void
  warn(message: string, ...args: unknown[]): void
}

/** Host dependencies of `SessionSweep`, injected so the module imports neither `Runtime` nor a Cordis `Context`. */
export interface SessionSweepHost {
  readonly workspace: WorkspaceArchiving
  readonly sessions: SessionLineage
  /** Ended tickets to sweep, and KV for the bookkeeping that keeps a restore safe (`selfclean-sweep:archived`). */
  readonly store: Pick<Store, 'tickets' | 'get' | 'set' | 'delete'>
  readonly health: HealthEntry
  readonly logger: SessionSweepLogger
  /** The current configuration, read on each use so a volatile change applies without a restart; absent keys keep `DEFAULTS`. */
  config(): Partial<SessionSweepConfig>
}

/** Configuration of the session-count self-cleanup. */
export interface SessionSweepConfig {
  /** Whether the module does anything at all. Default `true`: hiding a finished ticket's Sessions is the point of it, and a
   * person who wants one back unarchives that row in the UI, which this module then leaves alone for that ticket. */
  enabled: boolean
  /** Whether a ticket's Sessions are hidden as its ticket ends. Default `true`: the end is the exact moment a worker is known
   * to be done, so nothing else has to be scanned; switched off, only the periodic back-fill can hide anything. */
  archiveOnEnd: boolean
  /** How often the back-fill sweep runs, in milliseconds. Default 6 hours: the sweep only catches archives that an event or a
   * restart missed, so scanning the ticket table more often than that costs reads for nothing. */
  sweepIntervalMs: number
  /** Grace after `Ticket.ended.at` before the sweep hides a Session, in milliseconds. Default 1 day: a person's follow-up
   * resumes an ended ticket within hours, and the sweep must not hide a Session they are about to talk to again. The event
   * path waits for nothing, because the Engine ends a ticket only once its worker really is done. */
  retentionMs: number
}

export const DEFAULTS: SessionSweepConfig = { enabled: true, archiveOnEnd: true, sweepIntervalMs: 6 * HOUR, retentionMs: DAY }

/** Bounds of the numeric settings, kept here rather than in `src/limits.ts` so this module owns them. */
export const SWEEP_LIMITS = {
  sweepIntervalMs: { min: MINUTE, max: 7 * DAY },
  retentionMs: { min: 0, max: 30 * DAY },
} as const

/** Sub-schema for the self-cleanup block of the plugin's `Config` (merge as `selfclean: SessionSweepSchema` into
 * `src/deployment.ts`). Every field is `.volatile()` because the sweep reads its configuration at each use. */
export const SessionSweepSchema = s.object({
  enabled: s.boolean().default(DEFAULTS.enabled).description('Hide the Sessions of ended tickets at all.').volatile(),
  archiveOnEnd: s.boolean().default(DEFAULTS.archiveOnEnd).description('Hide a ticket\'s Sessions as the ticket ends.').volatile(),
  sweepIntervalMs: s.number().min(SWEEP_LIMITS.sweepIntervalMs.min).max(SWEEP_LIMITS.sweepIntervalMs.max).step(1)
    .default(DEFAULTS.sweepIntervalMs).description('How often the back-fill sweep runs, in milliseconds.').volatile(),
  retentionMs: s.number().min(SWEEP_LIMITS.retentionMs.min).max(SWEEP_LIMITS.retentionMs.max).step(1)
    .default(DEFAULTS.retentionMs).description('Grace after a ticket ended before the sweep hides its Sessions, in milliseconds.').volatile(),
})
/** The volatile block a host `Config` yields for this schema; `currentConfig` reads the values out of it. */
export type SessionSweepVolatile = ReturnType<typeof SessionSweepSchema>

/** Read the current values of a volatile self-cleanup block, for `SessionSweepHost.config()`. */
export const currentConfig = (block: SessionSweepVolatile): SessionSweepConfig => ({
  enabled: block.enabled.get(), archiveOnEnd: block.archiveOnEnd.get(),
  sweepIntervalMs: block.sweepIntervalMs.get(), retentionMs: block.retentionMs.get(),
})

/** What one pass over the Sessions of one or more tickets did, by Session id. */
export interface SweepResult {
  /** Hidden by this pass; a Session already hidden — by an earlier pass or by a person — is asked for nothing. */
  archived: string[]
  /** Shown again because their ticket is open again and this module had hidden them. */
  restored: string[]
  /** Left visible because DSH still reported work running for them; the next sweep asks again. */
  deferred: string[]
  /** Left alone because the registry could not name them: no such Session live or persisted. */
  unknown: string[]
  /** Left visible because a person restored them from the archive after this module hid them; a resume forgets that. */
  releasedByPeople: string[]
  /** Workers whose subagent Sessions could not be listed, so only the worker itself was handled. */
  unreachable: string[]
  /** Whose handling failed in a way waiting cannot fix; reported to the health board. */
  failed: string[]
}

const empty = (): SweepResult => ({ archived: [], restored: [], deferred: [], unknown: [], releasedByPeople: [], unreachable: [], failed: [] })

/** KV: the Session ids this module hid, by ticket, so only what it hid is ever shown again. A person's own archive of the
 * same Session is left alone, and an id another path unarchived is dropped from the record. */
const ARCHIVED = record<Record<string, string[]>>('selfclean-sweep:archived')

/** KV: Sessions this module hid that a person then restored from the archive. Restoring one is their answer that it should
 * stay in view, so the sweep leaves it out instead of hiding it again on every pass; a resume of its ticket forgets that. */
const RELEASED = record<string[]>('selfclean-sweep:released')

/** The registry's refusal to hide a Session that still runs work (`@deepseek-ai/dsh-workspace/src/index.ts:63`); worth asking again. */
const active = (error: unknown): boolean => (error as { name?: string }).name === 'WorkspaceActiveSessionError'
/** The registry's refusal for a Session neither live nor persisted (`@deepseek-ai/dsh-workspace/src/index.ts:47`); nothing to hide. */
const unknownSession = (error: unknown): boolean => (error as { name?: string }).name === 'WorkspaceUnknownSessionError'

/**
 * Keeps the Sessions a finished ticket leaves in view down to none, by archiving them through DSH's workspace registry.
 * `Runtime` calls `onTicketEnded` where it sees the Engine's `ticket.ended` event; the periodic `sweep` back-fills what no
 * event delivered — archives missed while the plugin was down, and tickets older than this module. A ticket a person's
 * message resumed has its Sessions shown again, because an archived Session runs no model step (DSH's session controller
 * rejects a step for an archived Session or any subagent beneath one) and a hidden worker would leave the resumed ticket
 * stalled without a word. Archiving frees no memory: the Session stays in DSH's in-memory store until the core that created
 * it disposes it, which no plugin can ask for.
 */
export class SessionSweep {
  private timer?: ReturnType<typeof setTimeout>
  private stopped = false
  private running?: Promise<SweepResult>
  /** Sessions this process has hidden, for the health line when a pass found nothing to do. */
  private hidden = 0
  /** What the last pass could not finish: a Session id, or the pass itself when the store or the registry failed outright. */
  private failures: string[] = []
  /** Everything the module needs is injected; it owns no DSH registration to unwind. */
  constructor(private readonly host: SessionSweepHost) {}
  /** Arms the periodic back-fill sweep; the first pass runs one interval after start-up. Call once, after the Store is open. */
  install(): void { if (!this.stopped) this.arm() }
  /** Stops scheduling; a pass already running finishes on its own. The module registers nothing in DSH to unwind. */
  dispose(): void { this.stopped = true; clearTimeout(this.timer); this.timer = undefined }
  /**
   * Hides `ticketId`'s worker and reachable subagent Sessions as its ticket ends. Idempotent, and a no-op while `enabled` or
   * `archiveOnEnd` is off, or while the Engine still holds the ticket open — a resume that beat this event must not leave
   * the worker hidden.
   */
  async onTicketEnded(ticketId: string): Promise<SweepResult> {
    const result = empty()
    const settings = this.settings()
    if (!settings.enabled || !settings.archiveOnEnd || this.stopped) return result
    const ticket = this.host.store.tickets.get(ticketId)
    if (ticket && liveTicket(ticket)) return result
    try { await this.hide(ticketId, result) } catch (error) { this.fail(`ticket ${ticketId}`, error) }
    this.settle(result)
    return result
  }
  /** Shows `ticketId`'s Sessions again, when this module hid them. The sweep does the same for any ticket it finds open. */
  async onTicketResumed(ticketId: string): Promise<SweepResult> {
    const result = empty()
    if (!this.settings().enabled || this.stopped) return result
    try { await this.show(ticketId, result) } catch (error) { this.fail(`ticket ${ticketId}`, error) }
    this.settle(result)
    return result
  }
  /** One back-fill pass, coalescing concurrent callers into the pass already running; it never rejects. */
  sweep(): Promise<SweepResult> {
    return this.running ??= this.sweepOnce().finally(() => { this.running = undefined })
  }
  private async sweepOnce(): Promise<SweepResult> {
    const result = empty()
    const settings = this.settings()
    if (!settings.enabled || this.stopped) return result
    let tickets: { id: string; ended?: { at: string } }[]
    let kept: Record<string, string[]>
    try {
      tickets = this.host.store.tickets.list()
      kept = this.record()
    } catch (error) { this.fail('the ticket list', error); this.settle(result); return result }
    const cut = Date.now() - settings.retentionMs
    for (const ticket of tickets) {
      if (this.stopped) break
      try {
        if (ticket.ended) {
          // Within the grace, and nothing recorded for it yet, leave it in view; past it — or with an end this module cannot
          // date, which is never recent — `hide` is what makes the pass idempotent for anything already handled.
          const endedAt = Date.parse(ticket.ended.at)
          if (!kept[ticket.id] && !Number.isNaN(endedAt) && endedAt > cut) continue
          await this.hide(ticket.id, result)
        } else if (kept[ticket.id]?.length) {
          await this.show(ticket.id, result)
        }
      } catch (error) { this.fail(`ticket ${ticket.id}`, error) }
    }
    try { this.write(this.prune(this.record())) } catch (error) { this.fail('its cleanup record', error) }
    this.settle(result)
    return result
  }
  /** Hides one ticket's Sessions, recording exactly those this module hid; already hidden ids are asked for nothing, and so
   * are those a person restored from the archive, which stay in view while their ticket stays ended. */
  private async hide(ticketId: string, result: SweepResult): Promise<void> {
    const worker = workerSession(ticketId)
    const children = await this.lineage(worker, result)
    // Reversed catalog order, so every child is asked before the parent whose activity check reports it running.
    const ids = [...new Set<string>([...children.slice().reverse(), worker])]
    const ours = this.ours(ticketId)
    const keptOut = this.keptOut()
    for (const id of ids) {
      if (this.isArchived(id)) continue
      // This module hid it and it is in view again: a person restored it, which answers that it should stay in view.
      if (keptOut.includes(id) || ours.includes(id)) { result.releasedByPeople.push(id); this.release([id]); continue }
      try {
        await this.host.workspace.archiveSession(id)
        result.archived.push(id)
        ours.push(id)
        this.hidden++
      } catch (error) {
        if (active(error)) result.deferred.push(id)
        else if (unknownSession(error)) result.unknown.push(id)
        else {
          result.failed.push(id)
          this.host.logger.warn('dsh-windows-superagent could not hide the Session %s of ticket %s: %s', id, ticketId, String(error))
        }
      }
    }
    this.remember(ticketId, ours)
  }
  /** Shows again exactly what this module hid for one ticket, and forgets those it shows. */
  private async show(ticketId: string, result: SweepResult): Promise<void> {
    const left: string[] = []
    const ids = this.ours(ticketId)
    for (const id of ids) {
      if (!this.isArchived(id)) continue
      try {
        await this.host.workspace.unarchiveSession(id)
        result.restored.push(id)
      } catch (error) {
        left.push(id)
        result.failed.push(id)
        this.host.logger.warn('dsh-windows-superagent could not show the Session %s of ticket %s again: %s', id, ticketId, String(error))
      }
    }
    this.remember(ticketId, left)
    this.forgive(ids)
  }
  /** The subagent Sessions of `worker`, or nothing plus an honest note when DSH cannot list them. */
  private async lineage(worker: string, result: SweepResult): Promise<string[]> {
    try {
      return (await this.host.sessions.descendants(worker)).filter(id => id !== worker)
    } catch (error) {
      result.unreachable.push(worker)
      this.host.logger.info('dsh-windows-superagent cannot list the subagents of %s, so only its worker Session is hidden: %s', worker, String(error))
      return []
    }
  }
  /** Drops ids that stopped being hidden and tickets no longer stored, so the record names only what this module hides. */
  private prune(kept: Record<string, string[]>): Record<string, string[]> {
    for (const [ticketId, ids] of Object.entries(kept)) {
      const hidden = ids.filter(id => this.isArchived(id))
      if (!hidden.length || !this.host.store.tickets.get(ticketId)) delete kept[ticketId]
      else if (hidden.length !== ids.length) kept[ticketId] = hidden
    }
    return kept
  }
  private record(): Record<string, string[]> { return this.host.store.get(ARCHIVED) ?? {} }
  private write(kept: Record<string, string[]>): void {
    if (Object.keys(kept).length) this.host.store.set(ARCHIVED, kept)
    else this.host.store.delete(ARCHIVED)
  }
  /** Sessions a person restored after this module hid them, which the sweep therefore keeps out. */
  private keptOut(): string[] { return this.host.store.get(RELEASED) ?? [] }
  private release(ids: string[]): void {
    const kept = [...new Set([...this.keptOut(), ...ids])]
    if (kept.length) this.host.store.set(RELEASED, kept)
    else this.host.store.delete(RELEASED)
  }
  /** Forgets what was kept out, because their ticket is open again and its next end is a fresh reason to hide them. */
  private forgive(ids: string[]): void {
    const left = this.keptOut().filter(id => !ids.includes(id))
    if (left.length) this.host.store.set(RELEASED, left)
    else this.host.store.delete(RELEASED)
  }
  private ours(ticketId: string): string[] { return [...this.record()[ticketId] ?? []] }
  private remember(ticketId: string, ids: string[]): void {
    const kept = this.record()
    const unique = [...new Set(ids.filter(id => this.isArchived(id)))]
    if (unique.length) kept[ticketId] = unique
    else delete kept[ticketId]
    this.write(kept)
  }
  private isArchived(id: string): boolean { return this.host.workspace.archivedSessionIds.includes(id) }
  private settings(): SessionSweepConfig { return { ...DEFAULTS, ...this.host.config() } }
  /** Re-armed after every pass from the current value, so a volatile interval change applies without a restart. */
  private arm(): void {
    if (this.stopped) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.sweep().finally(() => this.arm())
    }, this.settings().sweepIntervalMs)
  }
  /** Reports a pass: what could not be finished is an error, work still running is only noted, and silence means the count is down. */
  private settle(result: SweepResult): void {
    const { health } = this.host
    const failures = [...new Set([...result.failed, ...this.failures])]
    this.failures = []
    if (failures.length) {
      health.set({ state: 'error', at: now(), detail: `dsh-windows-superagent could not finish part of its session cleanup: `
        + `${failures.slice(0, 3).join(', ')}${failures.length > 3 ? ` and ${failures.length - 3} more` : ''}; see its log` })
      return
    }
    const notes = [result.archived.length && `${result.archived.length} hidden`,
      result.restored.length && `${result.restored.length} shown again`,
      result.deferred.length && `${result.deferred.length} still running, left visible`,
      result.releasedByPeople.length && `${result.releasedByPeople.length} left in view as a person restored them`,
      result.unknown.length && `${result.unknown.length} with no Session left to hide`,
      result.unreachable.length && `${result.unreachable.length} with no subagent list`].filter(Boolean)
    health.set({ state: 'ready', at: now(), detail: notes.length ? `Finished ticket Sessions: ${notes.join('; ')}`
      : `Nothing left to hide; this process hid ${this.hidden} Session(s)` })
  }
  /** Notes and logs a store or registry failure that stopped a whole ticket or pass, so nothing rejects into the caller's ear. */
  private fail(what: string, error: unknown): void {
    this.failures.push(what)
    this.host.logger.warn('dsh-windows-superagent could not finish the cleanup of %s: %s', what, String(error))
  }
}
