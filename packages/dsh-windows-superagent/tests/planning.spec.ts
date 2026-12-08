import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Engine, MemoryRepositories, latestAssignment } from '../src/core/index.ts'
import type { Assessor, EngineOptions, Executor, OutboundMessage, Policy } from '../src/core/index.ts'
import { ticketCard } from '../src/app/cards.ts'
import { ticketSummary } from '../src/app/views/records.ts'
import { readResource, type ResourceHost } from '../src/app/resources.ts'

/** Minimal engine: no executor launch, no assessor traffic; enough to exercise createTicket and report. */
function engine() {
  const repo = new MemoryRepositories()
  const outbox: EngineOptions['outbox'] = { send: (_message: OutboundMessage) => {}, status: () => undefined, withdraw: () => {} }
  const assessor: Assessor = { request: vi.fn(), release: vi.fn() }
  const executor: Executor = { start: vi.fn(), deliver: vi.fn(), stop: vi.fn() }
  const policy: Policy = {
    version: 'v1', paused: false, evalTimeoutMs: 60_000,
    gate: () => ({ admissible: true, strength: 'explicit', basis: { via: 'listed' } }),
    revalidate: () => true, admitsInferred: () => true,
  }
  const scope: EngineOptions['scope'] = { scope: () => ({ listened: true, observed: false }) }
  const created = new Engine({ repo, scope, policy: () => policy, assessor, executor, outbox })
  return { repo, engine: created }
}

describe('ticket_create program link', () => {
  it('records program and milestone on the ticket', () => {
    const { repo, engine: e } = engine()
    const ticket = e.createTicket('t1', 'Plan work', 'plan-work', 'do it', undefined, undefined, 'calc-skill', 'M2')
    expect(ticket.program).toBe('calc-skill')
    expect(ticket.milestone).toBe('M2')
    expect(repo.tickets.get('t1')?.program).toBe('calc-skill')
  })

  it('omits the link when no program is given, and drops a milestone without one', () => {
    const { engine: e } = engine()
    const plain = e.createTicket('t2', 'Plain', 'plain', 'do it')
    expect(plain.program).toBeUndefined()
    expect(plain.milestone).toBeUndefined()
    const stray = e.createTicket('t3', 'Stray', 'stray', 'do it', undefined, undefined, undefined, 'M9')
    expect(stray.program).toBeUndefined()
    expect(stray.milestone).toBeUndefined()
  })

  it('shows the link on the board card', () => {
    const { engine: e } = engine()
    const ticket = e.createTicket('t4', 'Card', 'card', 'do it', undefined, undefined, 'calc-skill', 'M1')
    const card = ticketCard(ticket) as Record<string, unknown>
    expect(card.program).toBe('calc-skill')
    expect(card.milestone).toBe('M1')
  })

  it('shows the link on the ticket list row', () => {
    const { engine: e } = engine()
    const ticket = e.createTicket('t7', 'Row', 'row', 'do it', undefined, undefined, 'calc-skill', 'M1')
    const row = ticketSummary(ticket) as Record<string, unknown>
    expect(row.program).toBe('calc-skill')
    expect(row.milestone).toBe('M1')
  })
})

describe('report plan_state', () => {
  it('keeps planState on the assignment report', () => {
    const { repo, engine: e } = engine()
    e.createTicket('t5', 'Report', 'report', 'do it')
    const assignment = latestAssignment(repo.tickets.get('t5')!)!
    e.assignmentStarted('t5', assignment.id)
    e.report('t5', { state: 'progress', summary: 'going', planState: 's1-s2 done, s3 running' })
    expect(latestAssignment(repo.tickets.get('t5')!)?.report?.planState).toBe('s1-s2 done, s3 running')
  })

  it('leaves planState absent when the report omits it', () => {
    const { repo, engine: e } = engine()
    e.createTicket('t6', 'Report', 'report2', 'do it')
    const assignment = latestAssignment(repo.tickets.get('t6')!)!
    e.assignmentStarted('t6', assignment.id)
    e.report('t6', { state: 'progress', summary: 'going' })
    expect(latestAssignment(repo.tickets.get('t6')!)?.report?.planState).toBeUndefined()
  })
})

describe('programs resources', () => {
  let dir: string | undefined
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined })

  function hostWithPrograms() {
    dir = mkdtempSync(join(tmpdir(), 'programs-'))
    const program = join(dir, 'programs', 'calc-skill')
    mkdirSync(join(program, 'lanes'), { recursive: true })
    writeFileSync(join(program, 'PROGRAM.md'), '# PROGRAM\n\n## 里程碑\n\n| M1 | 完成 |\n')
    writeFileSync(join(program, 'decisions.md'), '- 2026-11-24 用户：先做 P0\n')
    writeFileSync(join(program, 'lanes', 'alice.md'), '## 2026-11-24 进展\n')
    const repo = new MemoryRepositories()
    const host = { store: repo, stateDir: dir, pages: { get: () => undefined, set: () => {} } } as unknown as ResourceHost
    return { host, repo, dir }
  }

  it('lists programs with their head and lanes', async () => {
    const { host } = hostWithPrograms()
    const listed = await readResource(host, 'programs', 0, 20) as { programs: { name: string; has_program: boolean; program_head: string; lanes: { file: string }[] }[] }
    expect(listed.programs.map(item => item.name)).toEqual(['calc-skill'])
    expect(listed.programs[0]!.has_program).toBe(true)
    expect(listed.programs[0]!.lanes.map(lane => lane.file)).toEqual(['alice.md'])
    expect(listed.programs[0]!.program_head).toContain('# PROGRAM')
  })

  it('reads one program whole, and refuses an unknown one', async () => {
    const { host } = hostWithPrograms()
    const page = await readResource(host, 'program/calc-skill', 0, 4000) as { text?: string } | string
    const text = typeof page === 'string' ? page : JSON.stringify(page)
    expect(text).toContain('PROGRAM.md')
    expect(text).toContain('alice.md')
    await expect(readResource(host, 'program/nope', 0, 4000)).rejects.toThrow('Unknown Program')
  })
})
