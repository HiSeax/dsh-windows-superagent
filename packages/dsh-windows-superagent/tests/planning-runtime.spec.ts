import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PLANNING_FILES } from '../src/app/planning.ts'
import { startRuntime } from './fixtures/host.ts'

describe('planning-with-files ticket scaffold', () => {
  it('creates the three non-empty files when a ticket is created and launched', async () => {
    const h = await startRuntime()
    try {
      const created = await h.runTool(h.runtime.masterId, 'orchestrator_ticket_create', {
        title: 'Planning scaffold integration', worktree_name: 'pwf-scaffold', assignment: 'Create the scaffold and verify it.',
      }) as { ticket_id: string }
      await h.runtime.idle()
      const ticket = h.runtime.store.tickets.get(created.ticket_id)
      expect(ticket?.execution?.directory).toBeTruthy()
      const directory = ticket!.execution!.directory
      const sizes = PLANNING_FILES.map(file => `${file}=${readFileSync(join(directory, file), 'utf8').length}`).join(' ')
      console.log('SCAFFOLD_RUNTIME', directory, sizes)
      for (const file of PLANNING_FILES) expect(readFileSync(join(directory, file), 'utf8').trim().length).toBeGreaterThan(0)
      expect(readFileSync(join(directory, 'task_plan.md'), 'utf8')).toContain('Planning scaffold integration')
      expect(readFileSync(join(directory, 'deliverable.md'), 'utf8')).toContain('## Summary')
      const audit = await h.runTool(h.runtime.masterId, 'orchestrator_read', { resource: 'plan' }) as {
        audit: { activeTickets: number; missingFiles: number; emptyFiles: number; notesKnown: number }
        report: string
      }
      expect(audit.audit).toMatchObject({ activeTickets: 1, missingFiles: 0, emptyFiles: 0, notesKnown: 1 })
      expect(audit.report).toContain('【planning-with-files 周报】')
      const route = await h.api('GET', 'planning-audit')
      expect(route.status).toBe(200)
      expect(route.body).toMatchObject({ activeTickets: 1, missingFiles: 0, emptyFiles: 0 })
    } finally { await h.stop() }
  })
})
