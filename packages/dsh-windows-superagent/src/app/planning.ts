/** planning-with-files tickets use three files; this module is their scaffold and hard gate. */
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Ticket } from '../core/index.ts'

export const PLANNING_FILES = ['task_plan.md', 'notes.md', 'deliverable.md'] as const
export interface PlanningGap { file: string; reason: 'missing' | 'empty' }
export interface PlanningGate { ok: boolean; directory?: string; gaps: PlanningGap[] }
type PlanningTicket = Pick<Ticket, 'id' | 'title' | 'owner' | 'createdAt' | 'execution'>

const stamp = (at = new Date()): string => at.toISOString().slice(0, 16).replace('T', ' ')
const ownerOf = (ticket: PlanningTicket): string => ticket.owner || 'unassigned'
const goalOf = (ticket: PlanningTicket): string => ticket.execution?.assignment?.trim().slice(0, 1200) || ticket.title

export function planningTemplates(ticket: PlanningTicket, at = new Date()): Record<(typeof PLANNING_FILES)[number], string> {
  const date = at.toISOString().slice(0, 10), time = stamp(at)
  const title = `# ${ticket.id} ${ticket.title}`
  return {
    'task_plan.md': `${title}

## Goal
${goalOf(ticket)}

## Steps
- [ ] Inspect the current state and record constraints — pending
- [ ] Implement the requested change — pending
- [ ] Verify the result and record evidence — pending
- [ ] Update deliverable.md before reporting ready — pending

## Acceptance Criteria
- [ ] The requested change is complete and tested or explicitly marked untested with a reason.
- [ ] notes.md records the commands, outputs, errors, and evidence paths used.
- [ ] deliverable.md states the conclusion, evidence, unfinished/blocked items, and decisions needed.

## Current Status
- state: pending
- last_update: ${time}
- next_step: Replace the first Step with the concrete next action and mark it in_progress.
`,
    'notes.md': `${title}

## Process evidence
Add timestamped entries here. Record commands, outputs, errors, attempts, and evidence paths.

## ${time}
- Planning scaffold created.
- Evidence: none yet
`,
    'deliverable.md': `${title}

## Summary
待补：用一句话写清结果或当前状态。

## Evidence
待补：列出可验证命令、数字、文件路径/行号/commit。

## Open issues
- 未完成/阻塞：待补；没有就写“无”。
- 需要拍板：待补；没有就写“无”。

- Owner: ${ownerOf(ticket)}
- Date: ${date}
`,
  }
}

/** Creates any missing planning files, leaving existing files untouched. */
export async function ensurePlanningFiles(ticket: PlanningTicket, at = new Date()): Promise<{ created: string[]; skipped: string[] }> {
  const directory = ticket.execution?.directory
  if (!directory) return { created: [], skipped: [] }
  await mkdir(directory, { recursive: true })
  const templates = planningTemplates(ticket, at)
  const created: string[] = [], skipped: string[] = []
  for (const file of PLANNING_FILES) {
    try {
      await writeFile(join(directory, file), templates[file], { encoding: 'utf8', flag: 'wx' })
      created.push(file)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'EEXIST') skipped.push(file)
      else throw error
    }
  }
  return { created, skipped }
}

/** Whether a ticket's three planning files exist and contain non-whitespace text. */
export async function planningGate(ticket: PlanningTicket): Promise<PlanningGate> {
  const directory = ticket.execution?.directory
  if (!directory) return { ok: false, gaps: PLANNING_FILES.map(file => ({ file, reason: 'missing' as const })) }
  const gaps: PlanningGap[] = []
  for (const file of PLANNING_FILES) {
    try {
      if (!(await readFile(join(directory, file), 'utf8')).trim()) gaps.push({ file, reason: 'empty' })
    } catch {
      // Fail closed: an unreadable file is treated as missing rather than letting a final report through.
      gaps.push({ file, reason: 'missing' })
    }
  }
  return { ok: gaps.length === 0, directory, gaps }
}

/** A tool-visible refusal with the exact gaps that must be repaired. */
/** A tool-visible refusal with the exact gaps that must be repaired. */
export function planningRefusal(gate: PlanningGate): { reported: false; planning_files: 'incomplete'; directory?: string; gaps: PlanningGap[]; fix: string } {
  return { reported: false, planning_files: 'incomplete', ...(gate.directory ? { directory: gate.directory } : {}), gaps: gate.gaps,
    fix: 'Create or repair these non-empty planning files before reporting ready, dropped, or done: ' + PLANNING_FILES.join(', ') }
}

export const PLANNING_UNKNOWN_STATUS = '状态未知-需重建计划'

export interface PlanningRecovery {
  ticketId: string
  title: string
  ok: boolean
  state: string
  nextStep: string
  lastUpdate?: string
  note?: string
}

export interface PlanningAuditTicket {
  ticketId: string
  title: string
  directory?: string
  gaps: PlanningGap[]
  notesUpdatedAt?: string
}

export interface PlanningAudit {
  generatedAt: string
  activeTickets: number
  fileSlots: number
  missingFiles: number
  emptyFiles: number
  missingRate: number
  emptyRate: number
  notesKnown: number
  notesUnknown: number
  tickets: PlanningAuditTicket[]
}

const sectionOf = (text: string, heading: string): string => {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex(line => new RegExp(`^##\\s+${heading}\\s*$`, 'i').test(line.trim()))
  if (start < 0) return ''
  const rest = lines.slice(start + 1)
  const end = rest.findIndex(line => /^##\s+/.test(line.trim()))
  return (end < 0 ? rest : rest.slice(0, end)).join('\n')
}

const fieldOf = (section: string, name: 'state' | 'next_step' | 'last_update'): string => {
  const match = section.match(new RegExp(`^[-*]\\s*${name}\\s*:\\s*(.+)$`, 'im'))
  return match?.[1]?.trim() ?? ''
}

/** Reads one active ticket's selected plan state for the boot self-check; unreadable plans fail closed with the fixed unknown status. */
export async function planningRecovery(ticket: PlanningTicket): Promise<PlanningRecovery> {
  const base: PlanningRecovery = { ticketId: ticket.id, title: ticket.title, ok: false, state: PLANNING_UNKNOWN_STATUS, nextStep: PLANNING_UNKNOWN_STATUS }
  const directory = ticket.execution?.directory
  if (!directory) return { ...base, note: 'No execution directory' }
  try {
    const text = await readFile(join(directory, 'task_plan.md'), 'utf8')
    const current = sectionOf(text, 'Current Status')
    const state = fieldOf(current, 'state'), nextStep = fieldOf(current, 'next_step'), lastUpdate = fieldOf(current, 'last_update')
    if (!state || !nextStep) return { ...base, note: 'Current Status has no state/next_step' }
    return { ticketId: ticket.id, title: ticket.title, ok: true, state, nextStep, ...(lastUpdate ? { lastUpdate } : {}) }
  } catch {
    return { ...base, note: 'task_plan.md unreadable' }
  }
}

/** One boot-notice line per recovered ticket, using the fixed unknown status when the plan cannot be read. */
export function planningRecoveryLine(recovery: PlanningRecovery): string {
  const head = `${recovery.ticketId} ${recovery.title}: ${recovery.ok ? recovery.state : PLANNING_UNKNOWN_STATUS}`
  const next = recovery.ok ? recovery.nextStep : recovery.note ?? PLANNING_UNKNOWN_STATUS
  const update = recovery.lastUpdate ? `; last_update=${recovery.lastUpdate}` : ''
  return `${head}; next_step=${next}${update}`
}

const notesStamp = (text: string): string | undefined => {
  const stamps = [...text.matchAll(/^##\s+(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2})/gm)].map(match => match[1]!)
  return stamps.at(-1)?.replace('T', ' ')
}

/** Scans active tickets for the three-file audit; increasing counters mean more missing/empty files, never a pass. */
export async function planningAudit(tickets: readonly PlanningTicket[]): Promise<PlanningAudit> {
  const rows: PlanningAuditTicket[] = []
  let missingFiles = 0, emptyFiles = 0, notesKnown = 0
  for (const ticket of tickets) {
    const gate = await planningGate(ticket)
    missingFiles += gate.gaps.filter(gap => gap.reason === 'missing').length
    emptyFiles += gate.gaps.filter(gap => gap.reason === 'empty').length
    let notesUpdatedAt: string | undefined
    const directory = ticket.execution?.directory
    if (directory) {
      try {
        const text = await readFile(join(directory, 'notes.md'), 'utf8')
        notesUpdatedAt = notesStamp(text)
        if (!notesUpdatedAt) notesUpdatedAt = (await stat(join(directory, 'notes.md'))).mtime.toISOString().slice(0, 16).replace('T', ' ')
      } catch { /* unreadable notes are unknown */ }
    }
    if (notesUpdatedAt) notesKnown += 1
    rows.push({ ticketId: ticket.id, title: ticket.title, ...(directory ? { directory } : {}), gaps: gate.gaps, ...(notesUpdatedAt ? { notesUpdatedAt } : {}) })
  }
  const fileSlots = tickets.length * PLANNING_FILES.length
  const rate = (count: number) => fileSlots ? Math.round(count / fileSlots * 10000) / 100 : 0
  return { generatedAt: new Date().toISOString(), activeTickets: tickets.length, fileSlots, missingFiles, emptyFiles,
    missingRate: rate(missingFiles), emptyRate: rate(emptyFiles), notesKnown, notesUnknown: tickets.length - notesKnown, tickets: rows }
}

/** Human-readable weekly report from the audit counters. */
export function planningWeeklyReport(audit: PlanningAudit): string {
  return `【planning-with-files 周报】活跃工单 ${audit.activeTickets}，三文件槽 ${audit.fileSlots}；`
    + `缺失 ${audit.missingFiles} (${audit.missingRate}%)，空文件 ${audit.emptyFiles} (${audit.emptyRate}%)；`
    + `notes 更新时间已知 ${audit.notesKnown}，未知 ${audit.notesUnknown}。`
}
