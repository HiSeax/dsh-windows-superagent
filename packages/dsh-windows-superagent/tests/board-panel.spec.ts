/** The merged board's aggregate rules and in-process host route. */
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { aggregate, registerBoardPanel, type BoardPanelContext, type BoardPanelDeps, type BoardTicket, type TeamInput } from '../src/app/board-panel.ts'

const team: TeamInput = {
  main: { id: 'lead', name: 'lead', role: 'lead', state: 'working' },
  members: [{ id: 't-1', name: '引星主线', role: '引星项目总负责', state: 'working', sessionId: 'teammate-1' }],
}
const ticket: BoardTicket = { id: 'T1', title: '修微信收图', state: 'executing', ownerMemberId: 't-1', updatedAt: '2026-11-06T16:00:00+08:00' }
const board = { tickets: [ticket] }

describe('merged board aggregate', () => {
  it('keeps roster names, roles and states while the newest active ticket fills the current-ticket fields', () => {
    const r = aggregate({ team, board, now: new Date('2026-11-06T16:40:00Z') })
    expect(r.members[0]).toMatchObject({ displayName: '引星主线', role: '引星项目总负责', ticketId: 'T1', ticketTitle: '修微信收图', state: 'working' })
    for (const ownerMemberId of ['t-1', '引星主线', 'teammate-1']) {
      const row = aggregate({ team, board: { tickets: [{ ...ticket, ownerMemberId }] }, now: new Date() }).members[0]!
      expect(row.ticketId, ownerMemberId).toBe('T1')
    }
  })

  it('degrades without board data but keeps the roster, and reports teamDown when the roster is unavailable', () => {
    const r = aggregate({ team, board: null, now: new Date() })
    expect(r.degraded?.source).toBe('superagent')
    expect(r.members[0]).toMatchObject({ displayName: '引星主线', state: 'working' })
    const down = aggregate({ team: { main: team.main, members: [] }, board, now: new Date(), teamDown: true })
    expect(down.teamDown).toBe(true)
    expect(down.members).toEqual([])
  })

  it('drops temporary workers whose ticket is done, removed or stale, but keeps them on a transient board outage', () => {
    const now = new Date('2026-11-24T09:30:00Z')
    const worker = (id: string, startedAt: string) => ({ sessionId: `worker-${id}`, ticketId: id, ticketTitle: id, startedAt })
    const item = (id: string, state: string, updatedAt: string) => ({ ...ticket, id, title: id, state, updatedAt })
    const r = aggregate({
      team: { ...team, workers: [worker('live', '2026-11-24T08:00:00Z'), worker('done', '2026-11-24T08:00:00Z'),
        worker('stale', '2026-11-21T02:00:00Z'), worker('gone', '2026-11-24T08:00:00Z')] },
      board: { tickets: [item('live', 'executing', '2026-11-24T09:00:00Z'), item('done', 'done', '2026-11-24T09:00:00Z'),
        item('stale', 'executing', '2026-11-21T02:35:00Z')] },
      now,
    })
    expect(r.workers.map(w => w.ticketId)).toEqual(['live'])
    const workers = [worker('x', '2026-11-01T00:00:00Z')]
    expect(aggregate({ team: { ...team, workers }, board: null, now }).workers).toEqual(workers)
  })
})

describe('merged board route', () => {
  let directory: string | undefined
  let server: Server | undefined
  afterEach(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()))
    server = undefined
    if (directory) rmSync(directory, { recursive: true, force: true })
    directory = undefined
  })

  async function mount(overrides: Partial<BoardPanelDeps> = {}) {
    directory = mkdtempSync(join(tmpdir(), 'board-panel-'))
    let handler: ((request: Parameters<typeof createServer>[0] extends never ? never : any, response: any) => Promise<void> | void) | undefined
    const disposeRoute = vi.fn()
    const ctx: BoardPanelContext = { webServer: { register: route => { handler = route.handler; expect(route.kind).toBe('prefix'); expect(route.path).toBe('/superagent-board'); return disposeRoute } } }
    const action = vi.fn(async () => ({ ok: true, message: '已重试' }))
    const teamUpdate = vi.fn(async (id: string, patch: { name?: string; role?: string; brief?: string }) => ({ id, ...patch }))
    const teamRemove = vi.fn(async (id: string) => ({ id, archived: true }))
    const dispose = registerBoardPanel(ctx, { stateDir: directory, team: async () => team, fetchBoard: async () => board, action, teamUpdate, teamRemove,
      now: () => new Date('2026-11-06T16:40:00Z'), ...overrides })
    const created = createServer((request, response) => { void handler!(request, response) })
    server = created
    await new Promise<void>(resolve => created.listen(0, '127.0.0.1', resolve))
    const port = (created.address() as AddressInfo).port
    return { base: `http://127.0.0.1:${port}/superagent-board`, action, teamUpdate, teamRemove, dispose, disposeRoute }
  }

  it('serves the page assets and live board/team JSON from the same route', async () => {
    const { base } = await mount()
    const page = await fetch(`${base}/`)
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('团队任务板')
    expect((await fetch(`${base}/app.js`)).status).toBe(200)
    expect((await fetch(`${base}/tokens.css`)).headers.get('content-type')).toContain('text/css')
    const data = await (await fetch(`${base}/board.json`)).json() as ReturnType<typeof aggregate>
    expect(data.members[0]).toMatchObject({ id: 't-1', ticketId: 'T1', state: 'working' })
    const teamView = await (await fetch(`${base}/team.json`)).json() as { teamDown: boolean; boardDown: boolean; members: unknown[] }
    expect(teamView).toMatchObject({ teamDown: false, boardDown: false })
    expect(teamView.members).toHaveLength(1)
    expect(await (await fetch(`${base}/healthz`)).json()).toEqual({ ok: true, service: 'superagent-board' })
  })

  it('routes board and team actions to the in-process runtime callbacks', async () => {
    const { base, action, teamUpdate, teamRemove } = await mount()
    const result = await fetch(`${base}/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'retry', ticketId: 'T1' }) })
    expect(result.status).toBe(200)
    expect(await result.json()).toEqual({ ok: true, message: '已重试' })
    expect(action).toHaveBeenCalledWith('retry', 'T1')
    const updated = await fetch(`${base}/team/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'update', id: 't-1', name: '新名字', role: '新角色' }) })
    expect(updated.status).toBe(200)
    expect(teamUpdate).toHaveBeenCalledWith('t-1', { name: '新名字', role: '新角色' })
    const removed = await fetch(`${base}/team/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'remove', id: 't-1' }) })
    expect(removed.status).toBe(200)
    expect(teamRemove).toHaveBeenCalledWith('t-1')
    expect((await fetch(`${base}/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"kind":"x","ticketId":"T1"}' })).status).toBe(400)
  })

  it('persists aliases in this instance stateDir and unregisters its route on dispose', async () => {
    const { base, disposeRoute, dispose } = await mount()
    expect(await (await fetch(`${base}/alias`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 't-1', name: 'Alice' }) })).json()).toEqual({ 't-1': 'Alice' })
    expect(await (await fetch(`${base}/aliases.json`)).json()).toEqual({ 't-1': 'Alice' })
    expect(disposeRoute).not.toHaveBeenCalled()
    dispose()
    expect(disposeRoute).toHaveBeenCalledOnce()
  })
})
