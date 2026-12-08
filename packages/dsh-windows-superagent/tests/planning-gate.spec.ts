import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PLANNING_FILES } from '../src/app/planning.ts'
import { startRuntime } from './fixtures/host.ts'

describe('planning-with-files hard gate', () => {
  it('refuses a worker ready report with the exact missing file, then accepts it after repair', async () => {
    const h = await startRuntime()
    try {
      const created = await h.runTool(h.runtime.masterId, 'orchestrator_ticket_create', {
        title: 'Worker gate', worktree_name: 'pwf-worker-gate', assignment: 'Verify the worker gate.',
      }) as { ticket_id: string }
      await h.runtime.idle()
      const ticket = h.runtime.store.tickets.get(created.ticket_id)!
      const directory = ticket.execution!.directory
      expect(ticket.ended).toBeUndefined()
      writeFileSync(join(directory, 'notes.md'), '  \n', 'utf8')
      const emptyRefused = await h.runTool(`worker-${ticket.id}`, 'orchestrator_report', { state: 'ready', summary: 'done' })
      console.log('REFUSED_WORKER_EMPTY', JSON.stringify(emptyRefused))
      expect(emptyRefused).toMatchObject({ reported: false, planning_files: 'incomplete', gaps: [{ file: 'notes.md', reason: 'empty' }] })
      expect(h.runtime.store.tickets.get(ticket.id)?.ended).toBeUndefined()
      rmSync(join(directory, 'notes.md'))
      const refused = await h.runTool(`worker-${ticket.id}`, 'orchestrator_report', { state: 'ready', summary: 'done' })
      console.log('REFUSED_WORKER', JSON.stringify(refused))
      expect(refused).toMatchObject({ reported: false, planning_files: 'incomplete', gaps: [{ file: 'notes.md', reason: 'missing' }] })
      expect(h.runtime.store.tickets.get(ticket.id)?.ended).toBeUndefined()
      writeFileSync(join(directory, 'notes.md'), '# Notes\n\nRepaired.\n', 'utf8')
      const accepted = await h.runTool(`worker-${ticket.id}`, 'orchestrator_report', { state: 'ready', summary: 'done' })
      console.log('ACCEPTED_WORKER', JSON.stringify(accepted))
      expect(accepted).toMatchObject({ reported: true })
      expect(h.runtime.store.tickets.get(ticket.id)?.ended?.outcome).toBe('completed')
    } finally { await h.stop() }
  })

  it('refuses a teammate ready report until the ticket files are complete, then queues it', async () => {
    const h = await startRuntime()
    try {
      const row = await h.runtime.team.add({ name: 'Planning gate', role: 'Verify team ready gate' })
      const created = await h.runTool(h.runtime.masterId, 'orchestrator_ticket_create', {
        title: 'Team gate', worktree_name: 'pwf-team-gate', assignment: 'Verify the team gate.', owner: row.id,
      }) as { ticket_id: string }
      await h.runtime.idle()
      const ticket = h.runtime.store.tickets.get(created.ticket_id)!
      const directory = ticket.execution!.directory
      rmSync(join(directory, 'task_plan.md'))
      const refused = await h.runTool(row.sessionId, 'orchestrator_team_report', { state: 'ready', summary: 'done' })
      console.log('REFUSED_TEAM', JSON.stringify(refused))
      expect(refused).toMatchObject({ ok: false, queued: false, planning_files: 'incomplete', gaps: [{ file: 'task_plan.md', reason: 'missing' }] })
      expect(h.runtime.team.status().pendingReports).toBe(0)
      writeFileSync(join(directory, 'task_plan.md'), readFileSync(join(directory, 'notes.md'), 'utf8'), 'utf8')
      const accepted = await h.runTool(row.sessionId, 'orchestrator_team_report', { state: 'ready', summary: 'done' })
      console.log('ACCEPTED_TEAM', JSON.stringify(accepted))
      expect(accepted).toMatchObject({ ok: true, queued: true })
      expect(h.runtime.team.takePendingReports()).toEqual([expect.objectContaining({ state: 'ready', summary: 'done' })])
    } finally { await h.stop() }
  })

  it('creates the three files non-empty and reports their sizes', async () => {
    const h = await startRuntime()
    try {
      const created = await h.runTool(h.runtime.masterId, 'orchestrator_ticket_create', {
        title: 'Scaffold evidence', worktree_name: 'pwf-scaffold-evidence', assignment: 'Create and size the scaffold.',
      }) as { ticket_id: string }
      await h.runtime.idle()
      const directory = h.runtime.store.tickets.get(created.ticket_id)!.execution!.directory
      const sizes = PLANNING_FILES.map(file => `${file}=${statSync(join(directory, file)).size}`).join(' ')
      console.log('SCAFFOLD', directory, sizes)
      expect(sizes).not.toContain('=0')
    } finally { await h.stop() }
  })
})
