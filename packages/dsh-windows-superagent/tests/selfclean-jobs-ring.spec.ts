/**
 * Self-clean jobs-ring: reclaim settled DSH job output bytes held in the
 * in-memory OutputRing, with an optional read-based fallback.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DSH_SETTLED_RETAIN_BYTES, DEFAULTS, JobsRing, JobsRingSchema, jobsRingConfigOf } from '../src/app/selfclean/jobs-ring.ts'

type Status = 'queued' | 'running' | 'completed' | 'failed' | 'killed' | 'cancelled'
interface MockJob {
  id: string
  owner: string
  status: Status
  output: { total: number; earliest: number }
  ring?: { bytes: number; trim: (cap: number) => void }
}

type SettledListener = (event: { type: 'settled'; job: MockJob }) => void

function mockJobs(initial: MockJob[] = []) {
  const jobs = new Map(initial.map(job => [job.id, { ...job, output: { ...job.output } }]))
  const settled: SettledListener[] = []
  const reads: Array<{ id: string; caller?: string }> = []
  const listCalls: string[] = []
  const service = {
    store: new Map<string, { ring: { trim: (cap: number) => void } }>(),
    events: {
      subscribe(_filter: unknown, listener: SettledListener) {
        settled.push(listener)
        return () => {
          const at = settled.indexOf(listener)
          if (at >= 0) settled.splice(at, 1)
        }
      },
    },
    list(owner?: string) {
      listCalls.push(owner ?? '')
      return [...jobs.values()].filter(job => !owner || job.owner === owner).map(job => ({ ...job, output: { ...job.output } }))
    },
    read(id: string, caller?: string) {
      reads.push({ id, caller })
      const job = jobs.get(id)
      if (!job) throw new Error(`missing job ${id}`)
      // Simulate DSH terminal read trimming to default cap.
      const cap = DSH_SETTLED_RETAIN_BYTES
      if (job.output.total - job.output.earliest > cap) job.output.earliest = job.output.total - cap
      if (job.ring) job.ring.trim(cap)
      return { chunks: [], next: job.output.total, lossy: job.output.earliest > 0 }
    },
  }
  for (const job of jobs.values()) {
    if (job.ring) service.store.set(job.id, { ring: job.ring })
  }
  return {
    service,
    reads,
    listCalls,
    get(id: string) { return jobs.get(id) },
    emitSettled(id: string) {
      const job = jobs.get(id)
      if (!job) throw new Error(`missing job ${id}`)
      const view = { ...job, output: { ...job.output } }
      for (const listener of [...settled]) listener({ type: 'settled', job: view })
      // A trim advanced the ring's earliest offset; the next projection sees the smaller window.
      if (job.ring && job.ring.bytes < job.output.total - job.output.earliest) job.output.earliest = job.output.total - job.ring.bytes
    },
    setBytes(id: string, total: number, earliest = 0) {
      const job = jobs.get(id)
      if (!job) throw new Error(`missing job ${id}`)
      job.output.total = total
      job.output.earliest = earliest
      if (job.ring) job.ring.bytes = total - earliest
    },
  }
}

function hostOf(jobs: ReturnType<typeof mockJobs>['service'] | undefined, overrides: Partial<{
  enabled: boolean
  sweepIntervalMs: number
  settledRetainBytes: number
  consumeUnread: boolean
  owners: string[]
  owns: (owner: string) => boolean
}> = {}) {
  const cfg = {
    enabled: overrides.enabled ?? true,
    sweepIntervalMs: overrides.sweepIntervalMs ?? 60_000,
    settledRetainBytes: overrides.settledRetainBytes ?? 256 * 1024,
    consumeUnread: overrides.consumeUnread ?? false,
  }
  const warnings: unknown[][] = []
  return {
    warnings,
    host: {
      jobs: () => jobs as never,
      owners: () => overrides.owners ?? ['s1'],
      owns: overrides.owns ?? ((owner: string) => (overrides.owners ?? ['s1']).includes(owner)),
      config: {
        enabled: { get: () => cfg.enabled },
        sweepIntervalMs: { get: () => cfg.sweepIntervalMs },
        settledRetainBytes: { get: () => cfg.settledRetainBytes },
        consumeUnread: { get: () => cfg.consumeUnread },
      },
      lifetime: { aborted: false } as AbortSignal,
      warn: (...args: unknown[]) => { warnings.push(args) },
    },
    cfg,
  }
}

function makeRing(bytes: number) {
  const ring = {
    bytes,
    trims: [] as number[],
    trim(cap: number) {
      ring.trims.push(cap)
      ring.bytes = Math.min(ring.bytes, cap)
    },
  }
  return ring
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('jobs-ring module contract', () => {
  it('exports defaults, schema, and config helper', () => {
    expect(DSH_SETTLED_RETAIN_BYTES).toBe(16 * 1024)
    expect(DEFAULTS.enabled).toBe(true)
    expect(DEFAULTS.sweepIntervalMs).toBe(10 * 60_000)
    expect(DEFAULTS.settledRetainBytes).toBe(16 * 1024)
    expect(DEFAULTS.consumeUnread).toBe(false)
    expect(JobsRingSchema).toBeTruthy()
    const cfg = jobsRingConfigOf({ jobsRingEnabled: { get: () => false }, jobsRingSweepIntervalMs: { get: () => 1000 }, jobsRingSettledRetainBytes: { get: () => 2048 }, jobsRingConsumeUnread: { get: () => true } } as never)
    expect(cfg.enabled.get()).toBe(false)
    expect(cfg.sweepIntervalMs.get()).toBe(1000)
    expect(cfg.settledRetainBytes.get()).toBe(2048)
    expect(cfg.consumeUnread.get()).toBe(true)
  })
})

describe('JobsRing', () => {
  it('trims settled owned job ring on settled event', () => {
    const ring = makeRing(1024)
    const jobs = mockJobs([{ id: 'j1', owner: 's1', status: 'completed', output: { total: 1024, earliest: 0 }, ring }])
    const { host } = hostOf(jobs.service, { settledRetainBytes: 128 })
    const cleaner = new JobsRing(host as never)
    cleaner.install()
    jobs.emitSettled('j1')
    expect(ring.trims).toEqual([128])
    expect(cleaner.stats().jobs).toBe(1)
    expect(cleaner.stats().bytes).toBe(896)
    cleaner.dispose()
  })

  it('ignores jobs not owned by host', () => {
    const ring = makeRing(1024)
    const jobs = mockJobs([{ id: 'j1', owner: 'other', status: 'completed', output: { total: 1024, earliest: 0 }, ring }])
    const { host } = hostOf(jobs.service, { settledRetainBytes: 128 })
    const cleaner = new JobsRing(host as never)
    cleaner.install()
    jobs.emitSettled('j1')
    expect(ring.trims).toEqual([])
    expect(cleaner.stats().jobs).toBe(0)
    cleaner.dispose()
  })

  it('sweeps owned terminal jobs on interval', async () => {
    const ring = makeRing(4096)
    const jobs = mockJobs([{ id: 'j1', owner: 's1', status: 'failed', output: { total: 4096, earliest: 0 }, ring }])
    const { host } = hostOf(jobs.service, { settledRetainBytes: 256, sweepIntervalMs: 1000 })
    const cleaner = new JobsRing(host as never)
    cleaner.install()
    expect(ring.trims).toEqual([])
    await vi.advanceTimersByTimeAsync(1000)
    expect(ring.trims).toEqual([256])
    expect(cleaner.stats().jobs).toBe(1)
    cleaner.dispose()
  })

  it('does nothing when disabled', async () => {
    const ring = makeRing(4096)
    const jobs = mockJobs([{ id: 'j1', owner: 's1', status: 'completed', output: { total: 4096, earliest: 0 }, ring }])
    const { host } = hostOf(jobs.service, { enabled: false, settledRetainBytes: 128, sweepIntervalMs: 1000 })
    const cleaner = new JobsRing(host as never)
    cleaner.install()
    jobs.emitSettled('j1')
    await vi.advanceTimersByTimeAsync(1000)
    expect(ring.trims).toEqual([])
    expect(cleaner.stats().jobs).toBe(0)
    cleaner.dispose()
  })

  it('falls back to read when consumeUnread is enabled and no ring access', () => {
    const jobs = mockJobs([{ id: 'j1', owner: 's1', status: 'completed', output: { total: 1024, earliest: 0 } }])
    // Remove store access to force read fallback.
    ;(jobs.service as any).store = undefined
    const { host } = hostOf(jobs.service, { settledRetainBytes: 128, consumeUnread: true })
    const cleaner = new JobsRing(host as never)
    cleaner.install()
    jobs.emitSettled('j1')
    expect(jobs.reads).toEqual([{ id: 'j1', caller: 's1' }])
    expect(cleaner.stats().jobs).toBe(1)
    cleaner.dispose()
  })

  it('skips when no ring access and consumeUnread is false', () => {
    const jobs = mockJobs([{ id: 'j1', owner: 's1', status: 'completed', output: { total: 1024, earliest: 0 } }])
    ;(jobs.service as any).store = undefined
    const { host } = hostOf(jobs.service, { settledRetainBytes: 128, consumeUnread: false })
    const cleaner = new JobsRing(host as never)
    cleaner.install()
    jobs.emitSettled('j1')
    expect(jobs.reads).toEqual([])
    expect(cleaner.stats().skipped).toBe(1)
    expect(cleaner.stats().jobs).toBe(0)
    cleaner.dispose()
  })

  it('does not trim when bytes are within cap', () => {
    const ring = makeRing(64)
    const jobs = mockJobs([{ id: 'j1', owner: 's1', status: 'completed', output: { total: 64, earliest: 0 }, ring }])
    const { host } = hostOf(jobs.service, { settledRetainBytes: 128 })
    const cleaner = new JobsRing(host as never)
    cleaner.install()
    jobs.emitSettled('j1')
    expect(ring.trims).toEqual([])
    expect(cleaner.stats().jobs).toBe(0)
    cleaner.dispose()
  })

  it('leaves a job that has not settled alone', () => {
    const ring = makeRing(1024)
    const jobs = mockJobs([{ id: 'j1', owner: 's1', status: 'running', output: { total: 1024, earliest: 0 }, ring }])
    const { host } = hostOf(jobs.service, { settledRetainBytes: 128 })
    const cleaner = new JobsRing(host as never)
    cleaner.install()
    jobs.emitSettled('j1')
    expect(ring.trims).toEqual([])
    expect(cleaner.stats().jobs).toBe(0)
    cleaner.dispose()
  })

  it('does not action a job already at the cap again', () => {
    const ring = makeRing(1024)
    const jobs = mockJobs([{ id: 'j1', owner: 's1', status: 'completed', output: { total: 1024, earliest: 0 }, ring }])
    const { host } = hostOf(jobs.service, { settledRetainBytes: 128 })
    const cleaner = new JobsRing(host as never)
    cleaner.install()
    jobs.emitSettled('j1')
    jobs.emitSettled('j1')
    expect(ring.trims).toEqual([128])
    expect(cleaner.stats().jobs).toBe(1)
    cleaner.dispose()
  })

  it('stops acting after dispose', () => {
    const ring = makeRing(1024)
    const jobs = mockJobs([{ id: 'j1', owner: 's1', status: 'completed', output: { total: 1024, earliest: 0 }, ring }])
    const { host } = hostOf(jobs.service, { settledRetainBytes: 128 })
    const cleaner = new JobsRing(host as never)
    cleaner.install()
    cleaner.dispose()
    jobs.emitSettled('j1')
    expect(ring.trims).toEqual([])
    expect(cleaner.stats().jobs).toBe(0)
  })

  it('dispose is idempotent', () => {
    const jobs = mockJobs([])
    const { host } = hostOf(jobs.service)
    const cleaner = new JobsRing(host as never)
    cleaner.install()
    cleaner.dispose()
    cleaner.dispose()
    expect(cleaner.stats().jobs).toBe(0)
  })
})
