/** The runtime-managed team: a persisted roster of teammates, each running in its own DSH Session. */
import { randomBytes } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { scopeOf, scopeParentOf } from '@deepseek-ai/dsh-scope'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-workspace'
import { WorkspaceUnknownSessionError } from '@deepseek-ai/dsh-workspace'
import { UserError } from '../core/errors.ts'
import type { Ticket } from '../core/model.ts'
import { ticketStage } from '../core/stage.ts'
import { KV } from '../kv.ts'
import { planningGate, type PlanningGate } from './planning.ts'
import type { Sessions } from './sessions.ts'
import type { Store } from './store.ts'

/** What the team reads of DSH's subagents: the direct children a Session had; an ended child has no Agent. */
interface SubagentRegistry {
  listChildren(parentSessionId: string): Promise<readonly { id: string }[]>
}

const subagentsOf = (context: Context): SubagentRegistry | undefined => context.get('subagents') as SubagentRegistry | undefined

/** One teammate the main Session manages at runtime: its brief and the DSH Session that runs it. */
export interface Teammate {
  /** Stable identity of the record, which survives renames; tools and the API also accept the current name. */
  readonly id: string
  /** Display name, which is also the Session's title; a person may use any script. */
  readonly name: string
  /** What this teammate is responsible for, in one sentence. */
  readonly role: string
  /** Extra standing instructions the teammate's system prompt includes, when set. */
  readonly brief?: string
  /**
   * Per-member tool policy: a deny mask over the preset-inherited global tools the teammate's Session sees.
   * Absent or empty means the preset default. `orchestrator_team_report` is registered in the Session's own scope and
   * is outside any deny mask, so it always stays available.
   */
  readonly toolsPolicy?: TeamToolsPolicy
  /** The DSH Session id that runs this teammate. */
  readonly sessionId: string
  readonly addedAt: string
  readonly updatedAt: string
}

/** A persisted deny mask over a teammate's preset-inherited tools; saving an empty list restores the preset default. */
export interface TeamToolsPolicy {
  deny: string[]
  updatedAt: string
}

/** One tool the matrix may offer: a preset-inherited global tool, or a currently denied one the policy still names. */
export interface TeamToolInfo {
  name: string
  description?: string
}

/** The tools a teammate must always keep; `orchestrator_team_report` is scoped to the Session, not maskable. */
export const TEAM_REQUIRED_TOOLS = ['orchestrator_team_report'] as const

/** A teammate as tools and the board read it: identity, responsibility, live state (running while its turn or a subagent runs) and last edit. */
export interface TeammateRow {
  id: string
  name: string
  role: string
  /** Extra standing instructions the teammate's system prompt includes, when set. */
  brief?: string
  sessionId: string
  state: Agent['status'] | 'stored'
  /** Live tool surface summary plus the persisted deny mask the teammate runs under. */
  tools: { count: number; hasReport: boolean; denied: string[] }
  /** The newest ticket this teammate owns or runs, when one is attributable; ended tickets are marked. */
  ticketId?: string
  ticketTitle?: string
  ticketEnded?: true
  updatedAt: string
}

/** One audited member change made from the panel or a main Session tool; message text is never recorded. */
export interface TeamAudit {
  at: string
  action: 'add' | 'update' | 'remove' | 'message'
  memberId: string
  name: string
  detail?: string
}

/** A report a teammate produced, persisted until the main Session's next turn starts. */
export interface TeamReport {
  id: string
  teammateId: string
  name: string
  sessionId: string
  state: 'progress' | 'ready' | 'blocked'
  summary: string
  question?: string
  at: string
}

/** The report queue operations `Sessions` calls when a teammate reports and when the main Session starts a turn. */
export interface TeamReports {
  queueReport(input: Omit<TeamReport, 'id' | 'at'>): TeamReport
  takePendingReports(): TeamReport[]
}

/** Whether this report needs the main Session to decide or act, rather than a progress note. */
function isDecisionReport(report: TeamReport): boolean {
  return report.state === 'ready' || (report.state === 'blocked' && report.question !== undefined && report.question.trim() !== '')
}

/** The steering event that makes the main Session process a delivery now instead of waiting for its next step. */
export function decisionText(report: TeamReport): string {
  return '[dsh-windows-superagent] Team decision event: process this report now.\n\n'
    + `team-report ${report.id} · ${report.name} · ${report.state}\n${report.summary}`
    + (report.question ? `\nQuestion: ${report.question}` : '')
    + '\n\nDecide and act: reply to the teammate, route/ask the person, or update the ticket. Do not leave it as read-only.'
}

/** What `/team` reports about wake/report health. */
export interface TeamStatus {
  lastWakeAt: string | null
  pendingReports: number
  failedReplies: number
  /** Live unowned tickets (whatever their origin) and the worker Session each runs, in oldest-active order. */
  workers: { sessionId: string; ticketId: string; ticketTitle: string; startedAt: string }[]
  /** The unowned running ticket the lead card names as its current work, when one exists. */
  leadTicketId?: string
  leadTicketTitle?: string
}

/** The teammate facts a Session's system prompt needs, read on every model request so edits apply at the next turn. */
export interface TeammateBrief {
  id: string
  name: string
  role: string
  brief?: string
}
/**
 * Whether an unowned ticket still runs a temporary worker: it is open, an assignment is running or queued, and the
 * ticket is not waiting on a person. A worker that asked a question leaves the ticket waiting for that answer, which
 * the board shows as a ticket needing a person rather than a temporary worker card that stays until somebody answers.
 * The ticket's origin does not matter: a ticket accepted from an IM conversation runs a worker exactly like a
 * self-created one, so only an explicit owner (a teammate's ticket) takes it off the lead's temporary workers.
 */
export function isWorkingTemporaryTicket(ticket: Ticket): boolean {
  return ticket.owner === undefined && !ticket.ended
    && ticket.assignments.some(assignment => assignment.state === 'running' || assignment.state === 'pending')
    && ticketStage(ticket).stage === 'working'
}

/**
 * The ticket the lead card names as its current work: the most recently updated unowned ticket that is actively
 * being worked. It uses the same rule as the temporary-worker list, so the lead and the worker card describe the
 * same ticket from the two sides (the dispatcher and the worker), never a teammate's ticket.
 */
export function leadTicketOf(tickets: readonly Ticket[]): Ticket | undefined {
  return tickets
    .filter(isWorkingTemporaryTicket)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))[0]
}

/** What `Team` needs from the host: DSH services, the Store's key-value area, and Session lifecycle helpers. */
export interface TeamHost {
  readonly context: Context
  readonly store: Pick<Store, 'get' | 'set'> & Partial<Pick<Store, 'tickets'>>
  readonly sessions: Pick<Sessions, 'ensure' | 'adopt' | 'prompt'> & Partial<Pick<Sessions, 'wake' | 'refreshTeammateTools'>>
  /** The main Session that receives teammate reports. */
  readonly masterId: string
  /** Whether a ready/blocked report wakes an idle main Session; absent means the product default (on). */
  readonly wakeOnTeammateReport?: () => boolean
  /** Count of reply effects stuck after repeated delivery failures, for `/team` visibility. */
  readonly failedReplies?: () => number
  /** Absolute working directory new teammate Sessions start in, shared with the main Session. */
  readonly stateDir: string
}

/**
 * Owns the deployment's team roster. A teammate is a record in `KV.team.roster` plus a DSH Session; adding, editing,
 * removing and messaging one are ordinary runtime operations that need no restart and no configuration edit. Edits to a
 * name, a responsibility or a brief reach the Session's next model request, whose system prompt re-reads the roster.
 */
export class Team {
  /** A short debounce coalesces reports from one delivery batch into one wake. */
  private static readonly WAKE_DEBOUNCE_MS = 50
  private wakeTimer: ReturnType<typeof setTimeout> | undefined
  private wakeInFlight = false
  private disposed = false
  constructor(private readonly host: TeamHost) {}

  /**
   * Stops the debounce timer; the Runtime calls this before closing the shared Store, whose reads the wake would use.
   * Safe to call more than once.
   */
  dispose(): void {
    this.disposed = true
    if (this.wakeTimer !== undefined) {
      clearTimeout(this.wakeTimer)
      this.wakeTimer = undefined
    }
  }

  /** The roster rows in roster order; a teammate whose Session is not loaded reports `stored`. */
  async list(): Promise<TeammateRow[]> {
    const subagents = subagentsOf(this.host.context)
    return Promise.all(this.roster().map(teammate => this.row(teammate, subagents)))
  }

  /** The newest panel/tool changes first, capped so the audit stays a small local record. */
  audit(): TeamAudit[] {
    return [...(this.host.store.get(KV.team.audit) ?? [])].reverse()
  }
  private recordAudit(action: TeamAudit['action'], member: { id: string; name: string }, detail?: string): void {
    const previous = this.host.store.get(KV.team.audit) ?? []
    this.host.store.set(KV.team.audit, [...previous, { at: new Date().toISOString(), action, memberId: member.id,
      name: member.name, ...(detail ? { detail } : {}) }].slice(-100))
  }

  /** The brief of the teammate a Session runs, or `undefined` when the Session is not a teammate. */
  brief(sessionId: string): TeammateBrief | undefined {
    const teammate = this.roster().find(item => item.sessionId === sessionId)
    return teammate && { id: teammate.id, name: teammate.name, role: teammate.role, ...(teammate.brief ? { brief: teammate.brief } : {}) }
  }

  /** The persisted deny mask of the teammate a Session runs, or `undefined` when the Session is not a teammate. */
  toolsPolicyOf(sessionId: string): TeamToolsPolicy | undefined {
    return this.roster().find(item => item.sessionId === sessionId)?.toolsPolicy
  }
  /** A stable signature of the deny mask, used to re-decorate a Session when its policy changed between turns. */
  toolsKeyOf(sessionId: string): string {
    return JSON.stringify([...(this.toolsPolicyOf(sessionId)?.deny ?? [])].sort())
  }
  /** The deny mask of the teammate a Session runs; an empty list means the preset default. */
  toolsDenyOf(sessionId: string): string[] {
    return [...(this.toolsPolicyOf(sessionId)?.deny ?? [])]
  }

  /** The preset-inherited tools the panel may switch for this teammate, plus its current deny mask. */
  async tools(teammate: string): Promise<{ available: TeamToolInfo[]; deny: string[]; mandatory: readonly string[] }> {
    const current = this.find(teammate)
    const available = await this.availableTools(current)
    return { available, deny: this.toolsDenyOf(current.sessionId), mandatory: TEAM_REQUIRED_TOOLS }
  }

  /**
   * Replaces a teammate's deny mask after validating every name against the preset-inherited tools its Session can see;
   * unknown names refuse to save. An empty list restores the preset default. An idle member is re-decorated at once, a
   * running one at its next turn (a policy change at turn end re-decorates before that turn's first step).
   */
  async updateTools(teammate: string, deny: string[]): Promise<{ teammate: TeammateRow; policy: TeamToolsPolicy | null }> {
    const current = this.find(teammate)
    const unique = [...new Set(deny.map(name => name.trim()).filter(Boolean))].sort()
    const known = new Set((await this.availableTools(current)).map(tool => tool.name))
    const unknown = unique.filter(name => !known.has(name))
    if (unknown.length > 0) throw new UserError('unknownTeammateTool', { name: current.name, tools: unknown.join(', ') })
    const policy: TeamToolsPolicy | undefined = unique.length > 0 ? { deny: unique, updatedAt: new Date().toISOString() } : undefined
    const next: Teammate = { ...current, updatedAt: new Date().toISOString(), ...(policy ? { toolsPolicy: policy } : {}) }
    if (!policy) delete (next as { toolsPolicy?: TeamToolsPolicy }).toolsPolicy
    this.save(this.roster().map(item => item.id === current.id ? next : item))
    this.recordAudit('update', next, policy ? `tools: deny ${unique.join(', ')}` : 'tools: preset default')
    const agent = this.host.context.agents.get(current.sessionId as SessionId)
    if (agent && agent.status !== 'running') await this.host.sessions.refreshTeammateTools?.(current.sessionId)
    return { teammate: await this.row(next, subagentsOf(this.host.context)), policy: policy ?? null }
  }

  /**
   * Adds a teammate and creates its Session, or adopts an existing Session by id. The record is stored before the
   * Session is created so its first system prompt already reads the brief; a failed creation restores the roster.
   */
  async add(input: { name: string; role: string; brief?: string; sessionId?: string }): Promise<TeammateRow> {
    const name = input.name.trim(), role = input.role.trim(), roster = this.roster()
    if (roster.some(teammate => teammate.name === name)) throw new UserError('teammateNameTaken', { name })
    const sessionId = input.sessionId?.trim() || `teammate-${randomBytes(6).toString('hex')}`
    if (roster.some(teammate => teammate.sessionId === sessionId)) throw new UserError('teammateNotAdoptable', { sessionId })
    const now = new Date().toISOString()
    const teammate: Teammate = { id: `t-${randomBytes(4).toString('hex')}`, name, role,
      ...(input.brief?.trim() ? { brief: input.brief.trim() } : {}), sessionId, addedAt: now, updatedAt: now }
    // Store first: the Session's decoration reads this roster entry when the Session is created or adopted.
    this.save([...roster, teammate])
    try {
      if (input.sessionId?.trim()) await this.host.sessions.adopt(sessionId, name)
      else await this.host.sessions.ensure(sessionId, this.host.stateDir, name, 'teammate')
    } catch (error) {
      this.save(roster)
      if (input.sessionId?.trim() && (error as { code?: unknown }).code === 'session/not-found') {
        throw new UserError('teammateNotAdoptable', { sessionId })
      }
      throw error
    }
    const row = await this.row(teammate, subagentsOf(this.host.context))
    this.recordAudit('add', teammate, input.sessionId?.trim() ? 'adopted an existing Session' : 'created a Session')
    return row
  }

  /** Changes a teammate's name, responsibility or brief; a new name also becomes its Session's title. An empty brief clears it. */
  async update(teammate: string, patch: { name?: string; role?: string; brief?: string }): Promise<TeammateRow> {
    const roster = this.roster(), current = this.find(teammate)
    const name = patch.name?.trim() ?? current.name
    if (patch.name !== undefined && roster.some(item => item.id !== current.id && item.name === name)) {
      throw new UserError('teammateNameTaken', { name })
    }
    const role = patch.role?.trim() ?? current.role
    const brief = patch.brief === undefined ? current.brief : patch.brief.trim() || undefined
    const next: Teammate = { ...current, name, role, ...(brief ? { brief } : {}), updatedAt: new Date().toISOString() }
    if (!brief) delete (next as { brief?: string }).brief
    if (name !== current.name) await this.host.context.sessionController.rename({ sessionId: current.sessionId as SessionId, title: name })
    this.save(roster.map(item => item.id === current.id ? next : item))
    const row = await this.row(next, subagentsOf(this.host.context))
    this.recordAudit('update', next, Object.keys(patch).filter(key => patch[key as keyof typeof patch] !== undefined).join(', '))
    return row
  }

  /**
   * Removes a teammate and archives its Session, stopping the work it still runs; the roster drops it either way, and a
   * Session that is already gone counts as archived. The durable archive set hides the Session from grouping surfaces.
   */
  async remove(teammate: string): Promise<{ id: string; name: string; sessionId: string; archived: boolean }> {
    const current = this.find(teammate), sessionId = current.sessionId as SessionId
    let archived = this.host.context.workspaceRegistry.archivedSessionIds.includes(sessionId)
    if (!archived) {
      try {
        await this.host.context.workspaceRegistry.archiveSession(sessionId, { stopActivity: true })
        archived = true
      } catch (error) {
        if (!(error instanceof WorkspaceUnknownSessionError)) throw error
      }
    }
    this.save(this.roster().filter(item => item.id !== current.id))
    this.recordAudit('remove', current, archived ? 'Session archived' : 'Session already gone')
    return { id: current.id, name: current.name, sessionId: current.sessionId, archived }
  }

  /** Sends one message into a teammate's Session: queued for its next turn, or steered into the current one. */
  async message(teammate: string, text: string, mode: 'queue' | 'steer'): Promise<{ id: string; sessionId: string; mode: 'queue' | 'steer' }> {
    const current = this.find(teammate)
    try {
      // A stored Session has no live Agent: resolve/resume it first so the follow-up below cannot silently no-op.
      await this.host.sessions.wake?.(current.sessionId)
      await this.host.sessions.prompt(current.sessionId, `team-message:${randomBytes(8).toString('hex')}`, text, mode)
      this.host.store.set(KV.team.lastWakeAt, new Date().toISOString())
    this.recordAudit('message', current, mode)
    } catch (error) {
      throw new Error(`Could not wake teammate ${current.name} (${current.sessionId}): ${error instanceof Error ? error.message : String(error)}`)
    }
    return { id: current.id, sessionId: current.sessionId, mode }
  }

  /** Wake/report health for `/team`: the latest successful wake and how many reports are waiting for the main turn. */
  status(): TeamStatus {
    const tickets = this.host.store.tickets?.list() ?? []
    const lead = leadTicketOf(tickets)
    return { lastWakeAt: this.host.store.get(KV.team.lastWakeAt) ?? null, pendingReports: this.pendingReports().length,
      failedReplies: this.host.failedReplies?.() ?? 0, workers: this.temporaryWorkers(tickets),
      ...(lead ? { leadTicketId: lead.id, leadTicketTitle: lead.title } : {}) }
  }

  /**
   * The unowned tickets still being worked, plus the deterministic worker Session each runs. A ticket whose worker asked
   * a person a question is not being worked: the board lists it among the tickets waiting for a person, and hanging a
   * temporary worker card under the lead for it would keep that card there until somebody answers. A ticket dispatched to a
   * teammate is that teammate's, shown on its card, not a temporary worker of the lead.
   */
  private temporaryWorkers(tickets: readonly Ticket[] = this.host.store.tickets?.list() ?? []): TeamStatus['workers'] {
    return tickets
      .filter(ticket => isWorkingTemporaryTicket(ticket))
      .map(ticket => {
        const assignment = ticket.assignments
          .filter(item => item.state === 'running' || item.state === 'pending')
          .sort((a, b) => (a.startedAt ?? a.createdAt).localeCompare(b.startedAt ?? b.createdAt) || a.id.localeCompare(b.id))[0]
        return { sessionId: `worker-${ticket.id}`, ticketId: ticket.id, ticketTitle: ticket.title,
          startedAt: assignment?.startedAt ?? assignment?.createdAt ?? ticket.createdAt }
      })
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.ticketId.localeCompare(b.ticketId))
  }

  /** Persists one report before it is shown to the main Session; the report id makes redelivery idempotent. */
  queueReport(input: Omit<TeamReport, 'id' | 'at'>): TeamReport {
    const report: TeamReport = { ...input, id: `r-${randomBytes(6).toString('hex')}`, at: new Date().toISOString() }
    this.host.store.set(KV.team.reports, [...this.pendingReports(), report])
    this.scheduleWake(report)
    return report
  }

  /** A teammate's delivery is a push signal: steer ready/blocked-question reports into the main Session, even while it runs. */
  private scheduleWake(report: TeamReport): void {
    if (this.disposed) return
    if (!isDecisionReport(report)) return
    if (this.wakeTimer !== undefined || this.wakeInFlight) return
    if (this.host.wakeOnTeammateReport?.() === false) return
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = undefined
      void this.wakeMaster().catch(error => {
        this.host.context.logger?.warn('dsh-windows-superagent could not wake the main Session from the team timer: %s', String(error))
      })
    }, Team.WAKE_DEBOUNCE_MS)
  }

  /** A report that needs a decision or a delivered result, unlike an ordinary progress report. */
  private decisionReports(): TeamReport[] { return this.pendingReports().filter(isDecisionReport) }

  private async wakeMaster(): Promise<void> {
    if (this.host.wakeOnTeammateReport?.() === false) return
    this.wakeInFlight = true
    try {
      const reports = this.decisionReports()
      if (reports.length === 0) return
      await this.host.sessions.wake?.(this.host.masterId)
      for (const report of reports) {
        await this.host.sessions.prompt(this.host.masterId, `team-decision:${report.id}`, decisionText(report), 'steer')
        this.removeReport(report.id)
      }
      this.host.store.set(KV.team.lastWakeAt, new Date().toISOString())
    } catch (error) {
      // A failed steer must not fail the teammate's report; the remaining reports stay queued for the next interaction.
      this.host.context.logger?.warn('dsh-windows-superagent could not steer the main Session for a teammate report: %s', String(error))
    } finally {
      this.wakeInFlight = false
    }
  }

  private removeReport(id: string): void {
    this.host.store.set(KV.team.reports, this.pendingReports().filter(report => report.id !== id))
  }

  /** Removes and returns every queued report; the caller injects them into the main Session's turn. */
  takePendingReports(): TeamReport[] {
    const reports = this.pendingReports()
    if (reports.length > 0) this.host.store.set(KV.team.reports, [])
    return reports
  }

  private pendingReports(): TeamReport[] { return this.host.store.get(KV.team.reports) ?? [] }

  private roster(): Teammate[] { return this.host.store.get(KV.team.roster) ?? [] }
  private save(roster: Teammate[]): void { this.host.store.set(KV.team.roster, roster) }
  /** Finds a teammate by id or by its current name. */
  private find(teammate: string): Teammate {
    const found = this.roster().find(item => item.id === teammate || item.name === teammate)
    if (!found) throw new UserError('unknownTeammate', { teammate })
    return found
  }
  private async row(teammate: Teammate, subagents = subagentsOf(this.host.context)): Promise<TeammateRow> {
    const agent = this.host.context.agents.get(teammate.sessionId as SessionId)
    const state: TeammateRow['state'] = agent?.status === 'running' || (agent !== undefined && await this.childrenWork(subagents, teammate.sessionId))
      ? 'running'
      : agent?.status ?? 'stored'
    const tools = { ...(agent === undefined ? { count: 0, hasReport: false } : this.toolsOf(agent)), denied: this.toolsDenyOf(teammate.sessionId) }
    const ticket = this.ticketOf(teammate)
    return { id: teammate.id, name: teammate.name, role: teammate.role, ...(teammate.brief ? { brief: teammate.brief } : {}),
      sessionId: teammate.sessionId, state, tools, ...(ticket ? { ticketId: ticket.id, ticketTitle: ticket.title, ...(ticket.ended ? { ticketEnded: true as const } : {}) } : {}),
      updatedAt: teammate.updatedAt }
  }
  /**
   * The teammate's live ticket first, else its most recently attributable ticket. Assignments carry no member field,
   * so only an explicit `owner` or a `worker-*` Session is accepted; an ended ticket is shown weakly, never guessed.
   */
  private ticketOf(teammate: Teammate): Ticket | undefined {
    const workerTicket = teammate.sessionId.startsWith('worker-') ? teammate.sessionId.slice('worker-'.length) : undefined
    const owned = (this.host.store.tickets?.list() ?? []).filter(ticket =>
      ticket.id === workerTicket || [teammate.id, teammate.name, teammate.sessionId]
        .includes((ticket as Ticket & { owner?: string }).owner ?? ''))
    return owned.filter(ticket => !ticket.ended && ticket.assignments.some(assignment => assignment.state === 'running' || assignment.state === 'pending'))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
      ?? owned.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
  }
  /**
   * The preset-inherited global tools a teammate's Session can see (the parent scope, as the Executor's own mask uses),
   * plus names its policy already denies so the matrix can re-enable them. `orchestrator_team_report` is scoped to the
   * Session and never listed: it is a mandatory report channel, not a switchable preset tool.
   */
  private async availableTools(teammate: Teammate): Promise<TeamToolInfo[]> {
    const wake = this.host.sessions.wake
    if (!wake) throw new UserError('teammateToolsUnavailable', { sessionId: teammate.sessionId })
    const agent = await wake.call(this.host.sessions, teammate.sessionId)
    const tools = agent.ctx?.tools
    if (!tools) throw new UserError('teammateToolsUnavailable', { sessionId: teammate.sessionId })
    const known = new Map<string, TeamToolInfo>()
    // Parent scope: the preset-inherited globals (the Executor mask's universe). Own scope: the same set after masks
    // plus the Session's scoped registrations. The union keeps currently-denied tools visible so they can be re-enabled.
    for (const scope of [scopeParentOf(agent), scopeOf(agent.ctx)]) {
      for (const schema of tools.getAll(scope)) {
        if (schema.name === 'orchestrator_team_report' || schema.name === 'run_code') continue
        if (!known.has(schema.name)) known.set(schema.name, { name: schema.name, ...(schema.description ? { description: schema.description } : {}) })
      }
    }
    for (const denied of this.toolsDenyOf(teammate.sessionId)) if (!known.has(denied)) known.set(denied, { name: denied })
    return [...known.values()].sort((a, b) => a.name.localeCompare(b.name))
  }
  /** The planning gate for a teammate's attributable ticket; no ticket is no gate, so session-only reports remain possible. */
  async readyGateForSession(sessionId: string): Promise<PlanningGate | undefined> {
    const teammate = this.roster().find(item => item.sessionId === sessionId)
    if (!teammate) return undefined
    const ticket = this.ticketOf(teammate)
    return ticket && !ticket.ended ? planningGate(ticket) : undefined
  }

  /** The live tool surface of a teammate, including the report tool whose disappearance users can spot at a glance. */
  private toolsOf(agent: Agent): { count: number; hasReport: boolean } {
    try {
      const tools = agent.ctx?.tools
      if (!tools) return { count: 0, hasReport: false }
      const schemas = tools.getAll(scopeOf(agent.ctx))
      return { count: schemas.length, hasReport: schemas.some(tool => tool.name === 'orchestrator_team_report') }
    } catch {
      return { count: 0, hasReport: false }
    }
  }
  /**
   * Whether any direct child of the Session still has an Agent: DSH's catalog lists the children a Session had, and one
   * that settled has no Agent. A Session that is not loaded runs no subagent, matching the Executor's stop rule.
   */
  private async childrenWork(subagents: SubagentRegistry | undefined, sessionId: string): Promise<boolean> {
    if (subagents === undefined) return false
    try {
      const children = await subagents.listChildren(sessionId)
      return children.some(child => this.host.context.agents.get(child.id as SessionId) !== undefined)
    } catch {
      return false
    }
  }
}
