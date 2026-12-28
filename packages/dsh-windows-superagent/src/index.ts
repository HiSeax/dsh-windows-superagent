/** Main plugin entry: mounts the Runtime, its board server and the restart callback for deployment account changes. */
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import { Runtime, waitForStateLock } from './app/runtime.ts'
import { buildBoard } from './app/board.ts'
import { boardActions } from './app/board-actions.ts'
import { startBoardServer, type BoardHealth } from './app/board-server.ts'
import { registerBoardPanel, type BoardPanelContext, type BoardPayload, type SubagentsReader, type TeamInput } from './app/board-panel.ts'
import type { Ticket } from './core/model.ts'
import { ticketStage } from './core/stage.ts'
import { Config, machineOf, type DeploymentConfig } from './deployment.ts'

export const name = 'dsh-windows-superagent'
export const inject = ['agents', 'sessionController', 'sessionPersistence', 'workspaceRegistry', 'permissionPresets', 'tools', 'systemPrompt', 'skills', 'webServer', 'llm', 'subprocess']
export { Config }

/** The loopback board port; 0 asks the OS for a free port so isolated instances cannot collide with production. */
const BOARD_PORT = Number(process.env.DSH_SUPERAGENT_BOARD_PORT ?? '0')
/** The health entries a watchdog needs to notice failed outbound delivery, without exposing the rest of the state. */
const BOARD_HEALTH_KEYS = ['weixin-poll', 'weixin-send', 'reply'] as const
/** A small read-only health digest for the board-token fallback when the DSH state endpoint requires a launch token. */
export function boardHealthSummary(runtime: Pick<Runtime, 'health'>): BoardHealth {
  const summary: BoardHealth = {}
  for (const name of BOARD_HEALTH_KEYS) {
    const entry = runtime.health[name]
    if (entry) summary[name] = { state: entry.state, detail: entry.detail, ...(entry.at ? { at: entry.at } : {}) }
  }
  return summary
}

/** Reads the board token, creating a 32-byte hex one with owner-only permissions when the file is missing or empty. */
function boardToken(stateDir: string): string {
  const path = join(stateDir, 'board-token')
  try {
    const stored = readFileSync(path, 'utf8').trim()
    if (stored) {
      chmodSync(path, 0o600)
      return stored
    }
  } catch {
    // Missing or unreadable: create it below.
  }
  const token = randomBytes(32).toString('hex')
  mkdirSync(stateDir, { recursive: true, mode: 0o700 })
  writeFileSync(path, `${token}\n`, { mode: 0o600 })
  chmodSync(path, 0o600)
  return token
}

/**
 * The board's state for a stored ticket. A ticket waiting on a person is `blocked` (the board's 待人工 group) for both a
 * structured question and a failed delivery, so a ticket nobody answered does not stay among the running ones; `delivery`
 * was the only person stage mapped to `blocked` before, which left `attention` looking like active work.
 */
export function boardTicketState(ticket: Ticket): string {
  if (ticket.ended) return ticket.ended.outcome === 'stopped' ? 'stopped' : 'done'
  const stage = ticketStage(ticket)
  if (stage.stage === 'person') return stage.action === 'answer' || stage.action === 'delivery' ? 'blocked' : stage.action
  return stage.stage === 'working' ? 'executing' : 'new'
}

/** The board's vocabulary for a roster state; running is the same state as its working. */
const boardTeamState = (state: string): string => state === 'running' ? 'working' : state === 'idle' || state === 'stored' ? state : 'unknown'

/** Reads the runtime roster into the shape the in-process board aggregate consumes. */
async function boardTeam(runtime: Runtime): Promise<TeamInput> {
  const rows = await runtime.team.list()
  const status = runtime.team.status()
  return {
    main: { id: 'lead', name: 'lead', role: 'lead', state: 'working' },
    members: rows.map(row => ({
      id: row.id, name: row.name, role: row.role, state: boardTeamState(row.state), sessionId: row.sessionId,
      ...(row.ticketId ? { ticketId: row.ticketId } : {}),
      ...(row.ticketTitle ? { ticketTitle: row.ticketTitle } : {}),
      ...(row.ticketEnded ? { ticketEnded: true as const } : {}),
    })),
    workers: status.workers,
  }
}

export async function apply(ctx: Context, config: DeploymentConfig): Promise<void> {
  const machine = machineOf(config)
  // The management panel provides its own settings UI, so disable DSH's auto-generated settings page.
  ctx.inject(['settings'], child => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
  // Volatile limits update in place without a restart; account changes restart dsh-windows-superagent. DSH's settings service stops
  // serving this entry while dsh-windows-superagent restarts and rereads it only on a configuration write, so trigger `describe()`
  // after restart to keep open configuration forms editable without a page reload.
  // TODO: drop the read once DSH's settings service rereads an entry whose plugin becomes active again.
  const restart = (): void => {
    ctx.fiber.restart().then(() => { ctx.get('settings')?.describe() }).catch((error: unknown) => { ctx.logger.error('dsh-windows-superagent restart failed: %s', String(error)) })
  }
  // A killed previous host keeps its lock for proper-lockfile's stale window; wait it out so a fast restart still activates.
  await waitForStateLock(machine.stateDir)
  const runtime = new Runtime(ctx, machine, restart, { bootNotice: config.bootNotice, heartbeat: config.heartbeat })
  ctx.effect(() => async () => { await runtime.stop() })
  await runtime.ready
  ctx.logger.info(runtime.configured() ? 'dsh-windows-superagent ready; the Superagent sidebar entry opens the management panel' : `dsh-windows-superagent is waiting for setup: ${runtime.setupProblem?.detail ?? ''}`)
  // The board snapshot: stored tickets and the live team roster, so the board shows a teammate the runtime added
  // or hides one the runtime removed without a restart. A ticket dispatched to a teammate is that member's, and a
  // self-created one without an owner is the main Session's own.
  const snapshot = async (): Promise<unknown> => {
    const roster = await runtime.team.list()
    const names = new Map(roster.map(teammate => [teammate.id, teammate.name]))
    return buildBoard({
      tickets: runtime.store.tickets.list().map(ticket => {
        const self = ticket.origin.kind === 'self'
        const memberName = ticket.owner === undefined ? undefined : names.get(ticket.owner)
        return {
          id: ticket.id,
          title: ticket.title,
          state: boardTicketState(ticket),
          owner: ticket.owner ?? (self ? 'main' : null),
          ownerKind: ticket.owner === undefined && self ? 'main' as const : 'member' as const,
          ...(memberName !== undefined ? { ownerLabel: memberName } : self ? { ownerLabel: '主会话自建' } : {}),
          updatedAt: ticket.updatedAt,
          summary: ticket.assignments.reduce((summary, assignment) => assignment.report?.summary ?? summary, ''),
          origin: self ? 'self' as const : 'trigger' as const,
        }
      }),
      members: roster.map(teammate => ({ id: teammate.id, name: teammate.name, role: teammate.role, state: teammate.state })),
    })
  }
  // The board UI is served by the same DSH web server and reads this runtime directly: one bundle, one plugin row.
  try {
    const disposeBoardPanel = registerBoardPanel(ctx as unknown as BoardPanelContext, {
      stateDir: machine.stateDir,
      team: () => boardTeam(runtime),
      fetchBoard: async () => await snapshot() as BoardPayload,
      action: boardActions(runtime.store, runtime.engine),
      teamUpdate: (id, patch) => runtime.team.update(id, patch),
      teamRemove: id => runtime.team.remove(id),
      subagents: (ctx as unknown as { get?: (name: string) => unknown }).get?.('subagents') as SubagentsReader | undefined,
    })
    ctx.effect(() => () => { disposeBoardPanel() })
  } catch (error) {
    ctx.logger.error('dsh-windows-superagent board panel did not register: %s', String(error))
  }
  try {
    const board = await startBoardServer({
      port: BOARD_PORT,
      token: boardToken(machine.stateDir),
      snapshot,
      action: boardActions(runtime.store, runtime.engine),
      team: runtime.team,
      health: () => boardHealthSummary(runtime),
    })
    try {
      writeFileSync(join(machine.stateDir, 'board-endpoint.json'), JSON.stringify({ url: board.url }) + '\n', { mode: 0o600 })
    } catch (error) {
      ctx.logger.warn('dsh-windows-superagent could not publish its board endpoint: %s', String(error))
    }
    ctx.effect(() => async () => { await board.close() })
    ctx.logger.info('dsh-windows-superagent board listening on %s', board.url)
  } catch (error) {
    ctx.logger.error('dsh-windows-superagent board did not start: %s', String(error))
  }
}
export type { Deployment, DeploymentConfig } from './deployment.ts'
export * from './core/index.ts'
