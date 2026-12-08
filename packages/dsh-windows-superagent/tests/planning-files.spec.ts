import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Ticket } from '../src/core/model.ts'
import { PLANNING_FILES, PLANNING_UNKNOWN_STATUS, ensurePlanningFiles, planningAudit, planningGate, planningRecovery, planningTemplates, planningWeeklyReport } from '../src/app/planning.ts'

const ticketIn = (directory: string): Pick<Ticket, 'id' | 'title' | 'createdAt' | 'execution'> => ({
  id: 't-planning', title: 'Planning scaffold test', createdAt: '2026-11-27T00:00:00Z',
  execution: { name: 't-planning', directory, assignment: 'Create and verify the scaffolding.' },
})

describe('planning-with-files scaffolding', () => {
  it('creates three non-empty files and accepts the complete gate', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'planning-scaffold-'))
    try {
      const ticket = ticketIn(directory)
      const result = await ensurePlanningFiles(ticket, new Date('2026-11-27T02:58:00Z'))
      expect(result.created).toEqual([...PLANNING_FILES])
      expect(result.skipped).toEqual([])
      for (const file of PLANNING_FILES) expect(readFileSync(join(directory, file), 'utf8').trim().length).toBeGreaterThan(0)
      expect(readFileSync(join(directory, 'task_plan.md'), 'utf8')).toContain('## Current Status')
      expect(readFileSync(join(directory, 'notes.md'), 'utf8')).toContain('2026-11-27 02:58')
      expect(readFileSync(join(directory, 'deliverable.md'), 'utf8')).toContain('## Open issues')
      await expect(planningGate(ticket)).resolves.toMatchObject({ ok: true, gaps: [] })
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })

  it('does not overwrite an existing planning file', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'planning-keep-'))
    try {
      const ticket = ticketIn(directory)
      writeFileSync(join(directory, 'task_plan.md'), '# Hand-written plan\n', 'utf8')
      const result = await ensurePlanningFiles(ticket)
      expect(result.created).toEqual(['notes.md', 'deliverable.md'])
      expect(result.skipped).toEqual(['task_plan.md'])
      expect(readFileSync(join(directory, 'task_plan.md'), 'utf8')).toBe('# Hand-written plan\n')
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })

  it('reports the exact missing and empty file', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'planning-gaps-'))
    try {
      const ticket = ticketIn(directory)
      await ensurePlanningFiles(ticket)
      writeFileSync(join(directory, 'deliverable.md'), '  \n', 'utf8')
      rmSync(join(directory, 'notes.md'))
      await expect(planningGate(ticket)).resolves.toMatchObject({ ok: false, gaps: [
        { file: 'notes.md', reason: 'missing' }, { file: 'deliverable.md', reason: 'empty' }] })
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })

  it('builds the documented template sections', () => {
    const templates = planningTemplates(ticketIn('C:/tmp/planning'), new Date('2026-11-27T02:58:00Z'))
    expect(templates['task_plan.md']).toContain('## Goal')
    expect(templates['task_plan.md']).toContain('## Steps')
    expect(templates['task_plan.md']).toContain('## Acceptance Criteria')
    expect(templates['notes.md']).toContain('## Process evidence')
    expect(templates['notes.md']).toContain('## 2026-11-27 02:58')
    expect(templates['deliverable.md']).toContain('## Summary')
    expect(templates['deliverable.md']).toContain('## Evidence')
    expect(templates['deliverable.md']).toContain('## Open issues')
  })

  it('recovers Current Status / Next Step and reports the fixed unknown status when unreadable', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'planning-recovery-'))
    try {
      const ticket = ticketIn(directory)
      await ensurePlanningFiles(ticket)
      const plan = readFileSync(join(directory, 'task_plan.md'), 'utf8')
        .replace(/## Current Status[\s\S]*$/, '## Current Status\n- state: in_progress\n- last_update: 2026-11-27 11:00\n- next_step: finish the audit\n')
      writeFileSync(join(directory, 'task_plan.md'), plan, 'utf8')
      const recovered = await planningRecovery(ticket)
      expect(recovered).toMatchObject({ ok: true, state: 'in_progress', nextStep: 'finish the audit', lastUpdate: '2026-11-27 11:00' })
      const audit = await planningAudit([ticket])
      expect(audit).toMatchObject({ activeTickets: 1, fileSlots: 3, missingFiles: 0, emptyFiles: 0, notesKnown: 1 })
      expect(planningWeeklyReport(audit)).toContain('【planning-with-files 周报】')
      rmSync(join(directory, 'task_plan.md'))
      await expect(planningRecovery(ticket)).resolves.toMatchObject({ ok: false, state: PLANNING_UNKNOWN_STATUS, nextStep: PLANNING_UNKNOWN_STATUS })
      await expect(planningAudit([ticket])).resolves.toMatchObject({ missingFiles: 1, emptyFiles: 0 })
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
})
