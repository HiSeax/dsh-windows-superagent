/** Session-count self-cleanup: hiding an ended ticket's worker and subagent Sessions, the back-fill sweep, and the restore on a resume. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { liveTicket, type Ticket } from '../src/core/index.ts'
import { HealthBoard } from '../src/infra/health.ts'
import { DEFAULTS, SessionSweep, SessionSweepSchema, currentConfig, workerSession,
  type SessionSweepConfig, type WorkspaceArchiving } from '../src/app/selfclean/session-sweep.ts'
import { workerSessionId } from '../src/executor/dsh.ts'
import type { Key } from '../src/kv.ts'
import type { Store } from '../src/app/store.ts'

/** an ended ticket whose worker still runs work: the registry refuses to hide it for now. */
const activeError = (): Error => Object.assign(new Error('cannot archive session: the session is active (turn)'), { name: 'WorkspaceActiveSessionError' })
/** A Session neither live nor persisted: there is nothing to hide. */
const unknownError = (): Error => Object.assign(new Error('cannot archive session: live sessions and session persistence hold no such session'), { name: 'WorkspaceUnknownSessionError' })

const FIX = Date.parse('2026-11-24T00:00:00.000Z')
const at = (ago: number): string => new Date(FIX - ago).toISOString()
const ended = (id: string, ago: number): Ticket => ({ id, ended: { at: at(ago), by: 'executor', outcome: 'completed' } }) as Ticket
const open = (id: string): Ticket => ({ id }) as Ticket

/** The fake workspace registry: the durable archive set, what it refuses, and the order it was asked in. */
function fakeWorkspace(refuse: (sessionId: string) => Error | undefined = () => undefined) {
  const ids = new Set<string>()
  const asked: string[] = []
  const workspace: WorkspaceArchiving & { asked: string[]; hide(id: string): void; show(id: string): void } = {
    get archivedSessionIds(): readonly string[] { return [...ids] },
    asked,
    async archiveSession(sessionId: string) {
      asked.push(sessionId)
      // DSH's archive set is idempotent, so asking for an id already in it would be a bug in the sweep.
      if (ids.has(sessionId)) throw new Error(`archive asked twice for ${sessionId}`)
      const failure = refuse(sessionId)
      if (failure) throw failure
      ids.add(sessionId)
    },
    async unarchiveSession(sessionId: string) { asked.push(sessionId); ids.delete(sessionId) },
    /** What a person does in the UI: hide or restore a row without the sweep's bookkeeping. */
    hide(id: string) { ids.add(id) },
    show(id: string) { ids.delete(id) },
  }
  return workspace
}

function sweepFixture(options: {
  tickets?: Ticket[]
  config?: Partial<SessionSweepConfig>
  refuse?: (sessionId: string) => Error | undefined
  descendants?: (worker: string) => Promise<string[]>
} = {}) {
  const all = options.tickets ?? []
  const kv: Record<string, unknown> = {}
  const store: Pick<Store, 'tickets' | 'get' | 'set' | 'delete'> = {
    tickets: {
      get: id => all.find(ticket => ticket.id === id),
      save: ticket => { all.splice(all.findIndex(item => item.id === ticket.id), 1, ticket) },
      list: () => [...all],
      open: () => all.filter(ticket => liveTicket(ticket)),
      active: () => all.filter(ticket => liveTicket(ticket)),
    },
    get: <V,>(name: Key<V>) => kv[name] as V | undefined,
    set: <V,>(name: Key<V>, value: V) => { kv[name] = value },
    delete: name => { delete kv[name] },
  }
  const workspace = fakeWorkspace(options.refuse)
  const logger = { info: vi.fn(), warn: vi.fn() }
  const health = new HealthBoard().claim('session-sweep')
  const descendants = vi.fn(options.descendants ?? (async () => []))
  const sweep = new SessionSweep({ workspace, sessions: { descendants }, store, logger, health, config: () => options.config ?? {} })
  return { sweep, workspace, store, kv, logger, health, descendants, tickets: all }
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: FIX }) })
afterEach(() => { vi.useRealTimers() })

it('names a ticket\'s worker Session exactly as the Executor does', () => {
  expect(workerSession('abc123')).toBe(workerSessionId('abc123'))
})

it('hides an ended ticket\'s worker and its subagent Sessions, deepest first, when its ticket ends', async () => {
  const h = sweepFixture({
    tickets: [ended('t1', 0)],
    descendants: async () => ['worker-t1-sub-a', 'worker-t1-sub-a-deep', 'worker-t1-sub-b'],
  })
  const result = await h.sweep.onTicketEnded('t1')
  expect(result.archived).toEqual(['worker-t1-sub-b', 'worker-t1-sub-a-deep', 'worker-t1-sub-a', 'worker-t1'])
  expect([...h.workspace.archivedSessionIds].sort()).toEqual(['worker-t1', 'worker-t1-sub-a', 'worker-t1-sub-a-deep', 'worker-t1-sub-b'])
  expect(h.health.get()).toMatchObject({ state: 'ready', detail: 'Finished ticket Sessions: 4 hidden' })
  expect(h.kv['selfclean-sweep:archived']).toEqual({ t1: ['worker-t1-sub-b', 'worker-t1-sub-a-deep', 'worker-t1-sub-a', 'worker-t1'] })
})

it('hides nothing for a ticket the Engine still holds open, so a resume that beat the event keeps its worker visible', async () => {
  const h = sweepFixture({ tickets: [open('t1')] })
  expect(await h.sweep.onTicketEnded('t1')).toMatchObject({ archived: [] })
  expect(h.workspace.asked).toEqual([])
})

it('is idempotent: a second call asks the registry for nothing it already hid', async () => {
  const h = sweepFixture({ tickets: [ended('t1', 0)] })
  expect((await h.sweep.onTicketEnded('t1')).archived).toEqual(['worker-t1'])
  expect((await h.sweep.onTicketEnded('t1')).archived).toEqual([])
  expect(h.workspace.asked).toEqual(['worker-t1'])
})

it('back-fills the Sessions no event hid, once their ticket\'s retention has passed, and finds nothing again', async () => {
  const h = sweepFixture({ tickets: [ended('old', DEFAULTS.retentionMs + 1000)], descendants: async () => ['worker-old-sub'] })
  expect(await h.sweep.sweep()).toMatchObject({ archived: ['worker-old-sub', 'worker-old'] })
  expect(await h.sweep.sweep()).toMatchObject({ archived: [] })
  expect(h.workspace.asked).toEqual(['worker-old-sub', 'worker-old'])
})

it('leaves a ticket that ended within the retention alone, and hides it from a later pass once the grace is over', async () => {
  const h = sweepFixture({ tickets: [ended('new', 60_000)], config: { sweepIntervalMs: 60_000 } })
  h.sweep.install()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(h.workspace.asked).toEqual([])
  await vi.advanceTimersByTimeAsync(DEFAULTS.retentionMs)
  expect(h.workspace.asked).toEqual(['worker-new'])
  h.sweep.dispose()
})

it('does nothing at all while disabled: no event archive, no sweep, and no ask to the registry', async () => {
  const h = sweepFixture({
    tickets: [ended('t1', 30 * DEFAULTS.retentionMs)],
    config: { enabled: false, sweepIntervalMs: 60_000 },
  })
  h.sweep.install()
  expect(await h.sweep.onTicketEnded('t1')).toMatchObject({ archived: [], restored: [] })
  expect(await h.sweep.sweep()).toMatchObject({ archived: [] })
  expect(await h.sweep.onTicketResumed('t1')).toMatchObject({ restored: [] })
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(h.workspace.asked).toEqual([])
  expect(h.kv).toEqual({})
  h.sweep.dispose()
})

it('waits for the sweep alone while archiveOnEnd is off, and then only past the retention', async () => {
  const h = sweepFixture({ tickets: [ended('t1', DEFAULTS.retentionMs + 1000)], config: { archiveOnEnd: false } })
  expect(await h.sweep.onTicketEnded('t1')).toMatchObject({ archived: [] })
  expect(h.workspace.asked).toEqual([])
  expect(await h.sweep.sweep()).toMatchObject({ archived: ['worker-t1'] })
})

it('leaves a Session the registry still reports as running visible, and hides it once that work has stopped', async () => {
  let running = true
  const h = sweepFixture({ tickets: [ended('t1', DEFAULTS.retentionMs + 1000)], refuse: () => (running ? activeError() : undefined) })
  expect(await h.sweep.sweep()).toMatchObject({ deferred: ['worker-t1'], archived: [], failed: [] })
  expect(h.health.get()).toMatchObject({ state: 'ready', detail: 'Finished ticket Sessions: 1 still running, left visible' })
  running = false
  expect(await h.sweep.sweep()).toMatchObject({ archived: ['worker-t1'] })
})

it('counts a Session that no longer exists as nothing to hide, not as a failure', async () => {
  const h = sweepFixture({ tickets: [ended('t1', 0)], refuse: () => unknownError() })
  expect(await h.sweep.onTicketEnded('t1')).toMatchObject({ unknown: ['worker-t1'], failed: [] })
  expect(h.health.get()?.state).toBe('ready')
  expect(h.kv).toEqual({})
})

it('hides the worker anyway when the subagent Sessions cannot be listed, and says so', async () => {
  const h = sweepFixture({
    tickets: [ended('t1', 0)],
    descendants: async () => { throw new Error('SUBAGENT_CONTROL_QUERY_UNAVAILABLE: the sessionQuery service is not loaded') },
  })
  expect(await h.sweep.onTicketEnded('t1')).toMatchObject({ archived: ['worker-t1'], unreachable: ['worker-t1'] })
  expect(h.logger.info).toHaveBeenCalledOnce()
  expect(h.health.get()).toMatchObject({ state: 'ready', detail: 'Finished ticket Sessions: 1 hidden; 1 with no subagent list' })
})

it('reports to the health board an archive that failed for a real reason', async () => {
  const h = sweepFixture({ tickets: [ended('t1', 0)], refuse: () => new Error('storage is read-only') })
  expect(await h.sweep.onTicketEnded('t1')).toMatchObject({ failed: ['worker-t1'] })
  expect(h.health.get()).toMatchObject({ state: 'error', detail: 'dsh-windows-superagent could not finish part of its session cleanup: worker-t1; see its log' })
  expect(h.logger.warn).toHaveBeenCalledOnce()
})

it('shows again what it hid once a person\'s message resumes the ticket, and never a Session a person archived itself', async () => {
  const h = sweepFixture({ tickets: [ended('t1', 0)], descendants: async () => ['worker-t1-sub'] })
  await h.sweep.onTicketEnded('t1')
  h.workspace.hide('worker-foreign')
  h.tickets.splice(0, 1, open('t1'))
  expect(await h.sweep.onTicketResumed('t1')).toMatchObject({ restored: ['worker-t1-sub', 'worker-t1'] })
  expect([...h.workspace.archivedSessionIds]).toEqual(['worker-foreign'])
  expect(h.kv).toEqual({})
  // Its next end is a fresh reason, so both of them are hidden again.
  h.workspace.show('worker-t1')
  h.tickets.splice(0, 1, ended('t1', 0))
  expect(await h.sweep.onTicketEnded('t1')).toMatchObject({ archived: ['worker-t1-sub', 'worker-t1'] })
})

it('keeps out a Session a person restored from the archive instead of hiding it again on every pass', async () => {
  const h = sweepFixture({ tickets: [ended('t1', DEFAULTS.retentionMs + 1000)] })
  expect(await h.sweep.sweep()).toMatchObject({ archived: ['worker-t1'] })
  h.workspace.show('worker-t1')
  expect(await h.sweep.sweep()).toMatchObject({ releasedByPeople: ['worker-t1'], archived: [] })
  expect(h.workspace.asked).toEqual(['worker-t1'])
  expect([...h.workspace.archivedSessionIds]).toEqual([])
  expect(h.kv['selfclean-sweep:released']).toEqual(['worker-t1'])
  expect(await h.sweep.sweep()).toMatchObject({ releasedByPeople: ['worker-t1'] })
})

it('forgets a record whose Session stopped existing, so nothing is ever asked to be shown again', async () => {
  const h = sweepFixture({ tickets: [open('t1')] })
  h.kv['selfclean-sweep:archived'] = { t1: ['worker-t1'] }
  expect(await h.sweep.sweep()).toMatchObject({ restored: [] })
  expect(h.workspace.asked).toEqual([])
  expect(h.kv).toEqual({})
})

it('reports a store that failed mid-pass instead of rejecting into its caller, and still swept what it could', async () => {
  const h = sweepFixture({ tickets: [ended('good', 0)], config: { retentionMs: 0 } })
  expect(await h.sweep.sweep()).toMatchObject({ archived: ['worker-good'] })
  // The next pass reads the store again: one failed read is reported and swept next time, never thrown at the caller.
  const list = h.store.tickets.list
  h.store.tickets.list = () => { throw new Error('database is locked') }
  await expect(h.sweep.sweep()).resolves.toMatchObject({ archived: [] })
  expect(h.logger.warn).toHaveBeenCalledWith('dsh-windows-superagent could not finish the cleanup of %s: %s', 'the ticket list', 'Error: database is locked')
  expect(h.health.get()).toMatchObject({ state: 'error', detail: 'dsh-windows-superagent could not finish part of its session cleanup: the ticket list; see its log' })
  h.store.tickets.list = list
  expect(await h.sweep.sweep()).toMatchObject({ archived: [] })
})

it('stops scheduling once disposed', async () => {
  const h = sweepFixture({ tickets: [ended('t1', 0)], config: { sweepIntervalMs: 60_000 } })
  h.sweep.install()
  h.sweep.dispose()
  await vi.advanceTimersByTimeAsync(10 * 60_000)
  expect(h.workspace.asked).toEqual([])
  expect(await h.sweep.sweep()).toMatchObject({ archived: [] })
})

it('reads its configuration again for every pass, so a volatile change applies without a restart', async () => {
  const config: Partial<SessionSweepConfig> = { sweepIntervalMs: 60_000, retentionMs: 0, enabled: false }
  const h = sweepFixture({ tickets: [ended('t1', 0)], config })
  h.sweep.install()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(h.descendants).not.toHaveBeenCalled()
  config.enabled = true
  await vi.advanceTimersByTimeAsync(60_000)
  expect(h.descendants).toHaveBeenCalledOnce()
  expect(h.workspace.asked).toEqual(['worker-t1'])
  config.sweepIntervalMs = 1000
  await vi.advanceTimersByTimeAsync(3 * 60_000)
  // The pass armed before the change still waits the old 60 seconds; every one after it goes at the new rate.
  expect(h.descendants.mock.calls.length).toBeGreaterThan(60)
  h.sweep.dispose()
})

it('defaults every setting and reads them through a volatile block', () => {
  expect(DEFAULTS).toEqual({ enabled: true, archiveOnEnd: true, sweepIntervalMs: 6 * 3600_000, retentionMs: 24 * 3600_000 })
  expect(currentConfig(SessionSweepSchema({}) as never)).toEqual(DEFAULTS)
})
