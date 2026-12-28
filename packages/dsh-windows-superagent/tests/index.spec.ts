import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Config, type Machine } from '../src/deployment.ts'
import { apply, boardHealthSummary, boardTicketState } from '../src/index.ts'
import type { Ticket } from '../src/core/model.ts'

// Stub Runtime to capture the resolved Machine settings and restart callback.
const runtimes = vi.hoisted(() => [] as { machine: Machine; restart: () => void }[])
vi.mock('../src/app/runtime.ts', () => ({ waitForStateLock: async () => {}, Runtime: class {
  ready = Promise.resolve()
  constructor(_ctx: unknown, readonly machine: Machine, readonly restart: () => void) { runtimes.push(this) }
  configured() { return true }
  async stop() {}
} }))
const boardServer = vi.hoisted(() => ({ start: vi.fn() }))
vi.mock('../src/app/board-server.ts', () => ({ startBoardServer: boardServer.start }))
/** Simulate the Cordis loader updating a volatile configuration reference in place. */
const commit = (reference: unknown, value: unknown) => { (reference as Record<symbol, (value: unknown) => void>)[Symbol.for('cosmokit.volatile.write')]!(value) }
const stateDirs: string[] = []

beforeEach(() => {
  boardServer.start.mockReset()
  boardServer.start.mockRejectedValue(new Error('board server is not under test'))
})

afterEach(() => {
  for (const directory of stateDirs.splice(0)) rmSync(directory, { recursive: true, force: true })
})

function context() {
  const handlers = new Map<string, () => void>()
  const configure = vi.fn(() => () => {})
  const describe = vi.fn(() => [])
  const registerRoute = vi.fn((_route: unknown) => () => {})
  const ctx = {
    on: vi.fn((name: string, handler: () => void) => { handlers.set(name, handler) }),
    inject: vi.fn((_services: string[], callback: (child: unknown) => void) => { callback({ effect: (effect: () => unknown) => effect(), settings: { configure } }) }),
    effect: vi.fn(),
    fiber: { restart: vi.fn(async () => {}) },
    get: vi.fn((name: string) => name === 'settings' ? { describe } : undefined),
    webServer: { register: registerRoute },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  }
  return { ctx, handlers, configure, describe, registerRoute }
}

it('reads a limit DSH commits a new value of without a restart, and asks DSH to generate no settings page', async () => {
  const { ctx, handlers, configure } = context()
  const config = Config({ stateDir: '/srv/state', promptMaxChars: 5000 })
  await apply(ctx as never, config)
  expect(configure).toHaveBeenCalledExactlyOnceWith({ auto: false }, ctx.fiber)
  const { machine } = runtimes.at(-1)!
  expect(machine.promptMaxChars.get()).toBe(5000)
  commit(config.promptMaxChars, 8000)
  expect(machine.promptMaxChars.get()).toBe(8000)
  expect(handlers.has('loader/volatile-update')).toBe(false)
  expect(ctx.fiber.restart).not.toHaveBeenCalled()
})

it('asks DSH to read its settings entry again once a restart it started finished', async () => {
  const { ctx, describe } = context()
  let finish = () => {}
  ctx.fiber.restart.mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
  await apply(ctx as never, Config({ stateDir: '/srv/state' }))
  // Saving a Source account change restarts dsh-windows-superagent, which re-runs setup and refreshes the settings descriptor.
  runtimes.at(-1)!.restart()
  await Promise.resolve()
  expect(describe).not.toHaveBeenCalled()
  finish()
  await vi.waitFor(() => { expect(describe).toHaveBeenCalledTimes(1) })
})

it('refuses keys of the previous configuration before registering anything', async () => {
  const { ctx } = context()
  await expect(apply(ctx as never, Config({ stateDir: '/srv/state', github: { cli: 'gh' } } as never))).rejects.toThrow('github (now on the GitHub Source)')
  expect(ctx.on).not.toHaveBeenCalled()
  expect(ctx.inject).not.toHaveBeenCalled()
})

it('puts a ticket waiting on a person in the board blocked group, not among the running ones', () => {
  const ticket = (over: Record<string, unknown> = {}): Ticket => ({
    id: 't', title: 'T', decisionId: 'd', mandate: {} as never, channels: [], assignments: [], inputs: [], undelivered: [],
    createdAt: '', updatedAt: '', ...over,
  } as unknown as Ticket)
  // A structured question and a failed delivery both wait on a person, and the board's blocked group is where a person acts.
  expect(boardTicketState(ticket({ attention: { id: 'q', question: '选 A 还是 B' } }))).toBe('blocked')
  expect(boardTicketState(ticket({ delivery: { id: 'd1' } }))).toBe('blocked')
  // A ready report waits on review, a running worker is executing, and an ended ticket keeps its outcome.
  expect(boardTicketState(ticket({ assignments: [{ id: 'a', state: 'running', createdAt: '', report: { state: 'ready', summary: 'x' } }] }))).toBe('review')
  expect(boardTicketState(ticket({ assignments: [{ id: 'a', state: 'running', createdAt: '' }] }))).toBe('executing')
  expect(boardTicketState(ticket({ ended: { at: '', by: 'executor', outcome: 'stopped' } }))).toBe('stopped')
})

it('publishes the actual board URL to board-endpoint.json and replaces a stale endpoint', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'superagent-endpoint-'))
  stateDirs.push(directory)
  writeFileSync(join(directory, 'board-endpoint.json'), '{"url":"http://127.0.0.1:62161"}\n')
  const close = vi.fn(async () => {})
  boardServer.start.mockResolvedValueOnce({ url: 'http://127.0.0.1:54321', close })
  const { ctx, registerRoute } = context()

  await apply(ctx as never, Config({ stateDir: directory }))

  expect(registerRoute).toHaveBeenCalledWith(expect.objectContaining({ kind: 'prefix', path: '/superagent-board', handler: expect.any(Function) }))

  const text = readFileSync(join(directory, 'board-endpoint.json'), 'utf8')
  expect(text).toBe('{"url":"http://127.0.0.1:54321"}\n')
  expect(JSON.parse(text)).toEqual({ url: 'http://127.0.0.1:54321' })
  expect(ctx.logger.error).not.toHaveBeenCalled()
  expect(ctx.logger.info).toHaveBeenCalledWith('dsh-windows-superagent board listening on %s', 'http://127.0.0.1:54321')
  expect(typeof (boardServer.start.mock.calls[0]![0] as { health?: unknown }).health).toBe('function')
})

it('hands the watchdog only the poll and outbound health digest, with its timestamps', () => {
  const health = {
    'weixin-poll': { state: 'ready', detail: 'polling', at: '2026-12-25T03:40:00.000Z' },
    'weixin-send': { state: 'error', detail: 'iLink sendMessage ret=-2 prepare failed', at: '2026-12-24T00:20:00.000Z' },
    reply: { state: 'error', detail: '1 waiting; the last failure: ret=-2', at: '2026-12-24T00:25:00.000Z' },
    runtime: { state: 'error', detail: 'unrelated entry' },
  }
  expect(boardHealthSummary({ health } as never)).toEqual({
    'weixin-poll': health['weixin-poll'],
    'weixin-send': health['weixin-send'],
    reply: health.reply,
  })
})
