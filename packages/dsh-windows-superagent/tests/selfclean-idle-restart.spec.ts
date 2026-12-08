/** The idle restart: dry-run defaults, the idle grace period, multi-signal idle checks, and watchdog retry behavior. */
import type { Volatile } from '@deepseek-ai/cordis'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HealthBoard } from '../src/infra/health.ts'
import { IDLE_RESTART_DEFAULTS, IdleRestart, IdleRestartSchema, idleRestartConfigOf, type IdleRestartConfig, type IdleRestartResponse } from '../src/app/selfclean/idle-restart.ts'
import { deferred } from './fixtures/async.ts'
import { reference } from './fixtures/deployment.ts'

const BASE = Date.parse('2026-11-24T12:00:00Z')
const at = (ms: number): void => { vi.setSystemTime(new Date(BASE + ms)) }

interface HarnessOptions {
  enabled?: boolean
  rssMB?: number
  sampleIntervalMs?: number
  idleGraceMs?: number
  failureCooldownMs?: number
  watchdogUrl?: Volatile<string>
}

/** A host whose signals and RSS stay mutable between samples, with a fetch spy that never reaches the network. */
function harness(options: HarnessOptions = {}) {
  const health = new HealthBoard().claim('idle-restart', { state: 'ready', detail: '' })
  const agents: { id: string; status: 'idle' | 'running'; pending?: number }[] = []
  const tickets: string[] = []
  const sessions: { id: string; running: boolean }[] = []
  const jobs: { id: string; status: string }[] = []
  let rss = (options.rssMB ?? 50) * 1024 * 1024
  const fetch = vi.fn(async (_url: string, _init: { method: 'POST'; signal: AbortSignal }): Promise<IdleRestartResponse> => ({ ok: true, status: 202 }))
  const flush = vi.fn(async () => {})
  const warn = vi.fn((_message: string) => {})
  const info = vi.fn((_message: string) => {})
  const lifetime = new AbortController()
  const config: IdleRestartConfig = {
    enabled: reference(options.enabled ?? false),
    rssThresholdMB: reference(100),
    sampleIntervalMs: reference(options.sampleIntervalMs ?? 10_000),
    idleGraceMs: reference(options.idleGraceMs ?? 30_000),
    watchdogUrl: options.watchdogUrl ?? reference(IDLE_RESTART_DEFAULTS.watchdogUrl),
    failureCooldownMs: reference(options.failureCooldownMs ?? 60_000),
  }
  const idleRestart = new IdleRestart({ agents: () => agents, sessions: async () => sessions, jobs: () => jobs, activeTickets: () => tickets,
    rss: () => rss, fetch, flush, config, health, lifetime: lifetime.signal, warn, info })
  return { idleRestart, agents, tickets, sessions, jobs, fetch, flush, warn, info, health, lifetime, setRss: (mb: number) => { rss = mb * 1024 * 1024 } }
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date(BASE)) })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('configuration', () => {
  it('keeps auto restart off by default and maps every Config key to a live value', () => {
    const config = idleRestartConfigOf(IdleRestartSchema({}))
    expect(config.enabled.get()).toBe(false)
    expect(config.rssThresholdMB.get()).toBe(3072)
    expect(config.sampleIntervalMs.get()).toBe(60_000)
    expect(config.idleGraceMs.get()).toBe(600_000)
    expect(config.watchdogUrl.get()).toBe('http://127.0.0.1:7899')
    expect(config.failureCooldownMs.get()).toBe(300_000)
    expect(() => IdleRestartSchema({ watchdogUrl: 'http://example.com:7899' })).toThrow()
  })
})

describe('dry run', () => {
  it('makes no request and reports only a dry-run warning when auto restart is disabled', async () => {
    const h = harness({ enabled: false, rssMB: 200 })
    at(10_000); await h.idleRestart.sample()
    at(20_000); await h.idleRestart.sample()
    expect(h.fetch).not.toHaveBeenCalled()
    expect(h.warn).not.toHaveBeenCalled()
    at(40_000); await h.idleRestart.sample()
    expect(h.fetch).not.toHaveBeenCalled()
    expect(h.warn).toHaveBeenCalledTimes(1)
    expect(h.warn).toHaveBeenCalledWith(expect.stringMatching(/auto restart is off.*dry run/))
    expect(h.health.get()).toMatchObject({ state: 'error', detail: expect.stringContaining('dry run') })
    at(80_000); await h.idleRestart.sample()
    expect(h.warn).toHaveBeenCalledTimes(1)
    expect(h.fetch).not.toHaveBeenCalled()
  })

  it('does not even read the watchdog address while auto restart is disabled', async () => {
    const h = harness({ enabled: false, rssMB: 200, watchdogUrl: { get: () => { throw new Error('the watchdog address must not be read in a dry run') } } })
    at(10_000); await h.idleRestart.sample()
    at(40_000); await h.idleRestart.sample()
    expect(h.fetch).not.toHaveBeenCalled()
    expect(h.warn).toHaveBeenCalledTimes(1)
  })
})

describe('restart request', () => {
  it('posts exactly one watchdog request once the idle grace period passes', async () => {
    const h = harness({ enabled: true, rssMB: 200 })
    at(10_000); await h.idleRestart.sample()
    at(40_000); await h.idleRestart.sample()
    expect(h.fetch).toHaveBeenCalledTimes(1)
    const [url, init] = h.fetch.mock.calls[0]!
    expect(init.method).toBe('POST')
    const parsed = new URL(String(url))
    expect(parsed.origin).toBe('http://127.0.0.1:7899')
    expect(parsed.pathname).toBe('/restart')
    expect(parsed.searchParams.get('delay')).toBe('3')
    expect(parsed.searchParams.get('reason')).toContain('RSS 200 MiB')
    expect(h.flush).toHaveBeenCalledTimes(1)
    expect(h.flush.mock.invocationCallOrder[0]).toBeLessThan(h.fetch.mock.invocationCallOrder[0]!)
    at(80_000); await h.idleRestart.sample()
    expect(h.fetch).toHaveBeenCalledTimes(1)
    expect(h.idleRestart.stats()).toMatchObject({ requests: 1, failures: 0 })
  })

  it('never requests a restart while any DSH Agent is running', async () => {
    const h = harness({ enabled: true, rssMB: 200, idleGraceMs: 0 })
    h.agents.push({ id: 'master', status: 'running' })
    at(10_000); await h.idleRestart.sample()
    at(100_000); await h.idleRestart.sample()
    expect(h.fetch).not.toHaveBeenCalled()
  })

  it('never requests a restart while a Ticket has a pending or running Assignment', async () => {
    const h = harness({ enabled: true, rssMB: 200, idleGraceMs: 0 })
    h.tickets.push('ticket-1')
    at(10_000); await h.idleRestart.sample()
    expect(h.fetch).not.toHaveBeenCalled()
  })

  it('defers to a Session controller row that is still running', async () => {
    const h = harness({ enabled: true, rssMB: 200, idleGraceMs: 0 })
    h.sessions.push({ id: 'other-plugin-session', running: true })
    at(10_000); await h.idleRestart.sample()
    expect(h.fetch).not.toHaveBeenCalled()
  })

  it('counts a pending inbox message or a running background job as work', async () => {
    const h = harness({ enabled: true, rssMB: 200, idleGraceMs: 0 })
    h.agents.push({ id: 'master', status: 'idle', pending: 1 })
    at(10_000); await h.idleRestart.sample()
    expect(h.fetch).not.toHaveBeenCalled()
    h.agents.length = 0
    h.jobs.push({ id: 'bash-1', status: 'running' })
    at(20_000); await h.idleRestart.sample()
    expect(h.fetch).not.toHaveBeenCalled()
  })

  it('rechecks the live Sessions after the flush and skips the request if a turn started meanwhile', async () => {
    const h = harness({ enabled: true, rssMB: 200, idleGraceMs: 0 })
    h.flush.mockImplementation(async () => { h.agents.push({ id: 'master', status: 'running' }) })
    at(10_000); await h.idleRestart.sample()
    expect(h.flush).toHaveBeenCalledTimes(1)
    expect(h.fetch).not.toHaveBeenCalled()
  })

  it('records a failed request and retries only after the failure cooldown', async () => {
    const h = harness({ enabled: true, rssMB: 200, idleGraceMs: 0, failureCooldownMs: 60_000 })
    h.fetch.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:7899'))
    at(10_000); await h.idleRestart.sample()
    expect(h.fetch).toHaveBeenCalledTimes(1)
    expect(h.warn).toHaveBeenCalledTimes(1)
    expect(h.warn).toHaveBeenCalledWith(expect.stringContaining('ECONNREFUSED'))
    expect(h.health.get()).toMatchObject({ state: 'error', detail: expect.stringContaining('ECONNREFUSED') })
    at(69_000); await h.idleRestart.sample()
    expect(h.fetch).toHaveBeenCalledTimes(1)
    expect(h.warn).toHaveBeenCalledTimes(1)
    at(70_000); await h.idleRestart.sample()
    expect(h.fetch).toHaveBeenCalledTimes(2)
    expect(h.idleRestart.stats()).toMatchObject({ requests: 2, failures: 1 })
  })

  it('reports a watchdog refusal with its response text and waits out the cooldown', async () => {
    const h = harness({ enabled: true, rssMB: 200, idleGraceMs: 0, failureCooldownMs: 60_000 })
    h.fetch.mockResolvedValueOnce({ ok: false, status: 429, text: async () => '{"error":"restart already pending"}' })
    at(10_000); await h.idleRestart.sample()
    expect(h.fetch).toHaveBeenCalledTimes(1)
    expect(h.warn).toHaveBeenCalledWith(expect.stringContaining('HTTP 429'))
    expect(h.health.get()).toMatchObject({ state: 'error', detail: expect.stringContaining('restart already pending') })
    at(69_000); await h.idleRestart.sample()
    expect(h.fetch).toHaveBeenCalledTimes(1)
  })
})

describe('below threshold and lifecycle', () => {
  it('does nothing while RSS stays below the threshold', async () => {
    const h = harness({ enabled: true, rssMB: 50 })
    at(10_000); await h.idleRestart.sample()
    at(100_000); await h.idleRestart.sample()
    expect(h.fetch).not.toHaveBeenCalled()
    expect(h.warn).not.toHaveBeenCalled()
    expect(h.health.get()).toMatchObject({ state: 'ready', detail: expect.stringContaining('below') })
  })

  it('samples on its own interval and stops after dispose', async () => {
    const h = harness({ rssMB: 50 })
    h.idleRestart.install()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.idleRestart.stats().samples).toBe(1)
    h.idleRestart.dispose()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.idleRestart.stats().samples).toBe(1)
  })

  it('does not re-arm or request a restart when disposed during an in-flight sample', async () => {
    const hold = deferred<void>()
    const h = harness({ enabled: true, rssMB: 200, idleGraceMs: 0 })
    h.flush.mockImplementation(() => hold.promise)
    h.idleRestart.install()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.idleRestart.stats().samples).toBe(1)
    h.idleRestart.dispose()
    hold.resolve()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.idleRestart.stats().samples).toBe(1)
    expect(h.fetch).not.toHaveBeenCalled()
  })
})
