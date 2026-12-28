/** In-process board aggregate and browser route, merged into dsh-windows-superagent's single bundle entry. */
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { UserError } from '../core/errors.ts'
import type { BoardActionResult } from './board-actions.ts'

/** One roster member as the aggregate reads it. */
export interface TeamMemberInput {
  id: string
  name: string
  role: string
  phase?: string
  state?: string
  sessionId?: string
  ticketId?: string
  ticketTitle?: string
  ticketEnded?: true
  /** Direct child agents that are running now; omitted when none or when the host reader is unavailable. */
  subagents?: { running: number; items: { id: string; label: string }[] }
}

/** A live self-created ticket and the worker Session running it; the board derives temporary-worker labels from order. */
export interface TemporaryWorker {
  sessionId: string
  ticketId: string
  ticketTitle: string
  startedAt: string
}

/** The roster face the board shows: the main Session plus the teammates and temporary workers. */
export interface TeamInput {
  main: TeamMemberInput
  members?: TeamMemberInput[]
  workers?: TemporaryWorker[]
}

/** One ticket from superagent's board payload; only the fields the board reads are named. */
export interface BoardTicket {
  id: string
  title: string
  state: string
  ownerMemberId?: string | null
  updatedAt: string
  summary?: string
}

/** The subset of superagent's board payload the aggregate consumes. */
export interface BoardPayload {
  tickets?: BoardTicket[]
}

/** One member row of the board's team area. */
export interface BoardMemberRow {
  id: string
  name: string
  role: string
  phase?: string
  state: string
  displayName: string
  ticketId: string | null
  ticketTitle: string | null
  lastActivityAt: string | null
  sessionId?: string
  subagents?: { running: number; items: { id: string; label: string }[] }
}

/** The board payload the iframe fetches. */
export interface BoardData {
  schemaVersion: number
  generatedAt: string
  degraded: { source: string; since: string } | null
  main: TeamMemberInput
  members: BoardMemberRow[]
  tickets: BoardTicket[]
  workers: TemporaryWorker[]
  /** True while the roster is unreachable; the members then come from a fallback roster. */
  teamDown?: boolean
}

/** A temporary worker whose ticket has been silent this long is treated as stalled and leaves the board. */
export const WORKER_STALE_MS = 6 * 60 * 60 * 1000

/** Ticket states that mean their owner is currently working on the board. */
const ACTIVE_TICKET_STATES = new Set(['evaluating', 'executing', 'review'])

/** The recent temporary workers that are really running. */
export function liveWorkers(workers: readonly TemporaryWorker[], tickets: readonly BoardTicket[] | null, now: Date): TemporaryWorker[] {
  if (tickets === null) return [...workers]
  const byId = new Map(tickets.map(ticket => [ticket.id, ticket]))
  return workers.filter(worker => {
    const ticket = byId.get(worker.ticketId)
    if (ticket === undefined || ticket.state !== 'executing') return false
    const last = Math.max(Date.parse(ticket.updatedAt) || 0, Date.parse(worker.startedAt) || 0)
    return last > 0 && now.getTime() - last < WORKER_STALE_MS
  })
}

const ownerKeys = (member: Pick<TeamMemberInput, 'id' | 'name' | 'sessionId'>): string[] =>
  [member.id, member.name, member.sessionId].filter((key): key is string => typeof key === 'string' && key !== '')

/** One member's newest active ticket, or undefined while it has none. */
export function newestActiveTicket(tickets: readonly BoardTicket[], member: Pick<TeamMemberInput, 'id' | 'name' | 'sessionId'>): BoardTicket | undefined {
  const keys = new Set(ownerKeys(member))
  return tickets
    .filter(ticket => typeof ticket.ownerMemberId === 'string' && keys.has(ticket.ownerMemberId) && ACTIVE_TICKET_STATES.has(ticket.state))
    .reduce<BoardTicket | undefined>((newest, ticket) => !newest || ticket.updatedAt > newest.updatedAt ? ticket : newest, undefined)
}

const boardState = (state: string): string => state === 'running' ? 'working' : state

/** Builds one member row: the roster owns name, role and state; the newest active ticket fills the current-ticket fields. */
export function aliasMember(member: TeamMemberInput, tickets: readonly BoardTicket[], boardAvailable = true): BoardMemberRow {
  const latest = newestActiveTicket(tickets, member)
  const state = member.state !== undefined && member.state !== ''
    ? boardState(member.state)
    : latest ? 'working' : boardAvailable ? 'idle' : 'unknown'
  const row: BoardMemberRow = {
    id: member.id,
    name: member.name,
    role: member.role,
    state,
    displayName: member.name.trim() === '' ? member.id : member.name,
    ticketId: latest?.id ?? null,
    ticketTitle: latest?.title ?? null,
    lastActivityAt: latest?.updatedAt ?? null,
  }
  return {
    ...row,
    ...(member.phase === undefined ? {} : { phase: member.phase }),
    ...(member.sessionId === undefined || member.sessionId === '' ? {} : { sessionId: member.sessionId }),
    ...(member.ticketId === undefined ? {} : { ticketId: member.ticketId }),
    ...(member.ticketTitle === undefined ? {} : { ticketTitle: member.ticketTitle }),
    ...(member.ticketEnded === undefined ? {} : { ticketEnded: member.ticketEnded }),
    ...(member.subagents === undefined ? {} : { subagents: member.subagents }),
  } as BoardMemberRow & { ticketEnded?: true }
}

/** Merges the roster with superagent's board; a missing board degrades tickets but keeps the roster visible. */
export function aggregate({ team, board, now, teamDown = false }: { team: TeamInput; board: BoardPayload | null; now: Date; teamDown?: boolean }): BoardData {
  const tickets = board?.tickets ?? []
  const degraded = board ? null : { source: 'superagent', since: now.toISOString() }
  return {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    degraded,
    main: team.main,
    members: (team.members ?? []).map(member => aliasMember(member, tickets, board !== null)),
    tickets,
    workers: liveWorkers(team.workers ?? [], board === null ? null : tickets, now),
    ...(teamDown ? { teamDown: true } : {}),
  }
}

/** The subset of DSH's subagent runtime the board reads; absent when the host does not expose it. */
export interface SubagentEntry {
  kind: 'child' | 'diagnostic'
  id: string
  parentId?: string
  depth?: number
  activity?: 'running' | 'inactive'
  label?: string
}
export interface SubagentsReader {
  listDescendants(sessionId: string): Promise<SubagentEntry[]>
}

/** A board team view with the source's health flags, as `/team.json` returns it. */
export interface TeamView {
  generatedAt: string
  main: TeamMemberInput
  members: BoardMemberRow[]
  workers: TemporaryWorker[]
  teamDown: boolean
  boardDown: boolean
}

/** What the merged board route needs from the running superagent runtime. */
export interface BoardPanelDeps {
  stateDir: string
  team: () => Promise<TeamInput | null> | TeamInput | null
  fetchBoard: () => Promise<BoardPayload | null>
  action: (kind: string, ticketId: string) => Promise<BoardActionResult>
  teamUpdate: (id: string, patch: { name?: string; role?: string; brief?: string }) => Promise<unknown>
  teamRemove: (id: string) => Promise<unknown>
  subagents?: SubagentsReader
  now?: () => Date
  /** Test override; in normal use the assets are found relative to this module or the built lib entry. */
  assetsDir?: string
}

/** The part of the host context the board route needs. */
export interface BoardPanelContext {
  webServer: {
    register(route: {
      kind: 'prefix'
      path: string
      handler: (request: IncomingMessage, response: ServerResponse) => Promise<void> | void
    }): () => void
  }
}

const DEFAULT_TEAM: TeamInput = { main: { id: 'lead', name: 'lead', role: 'lead', state: 'working' }, members: [] }
const MAX_BODY_BYTES = 16 * 1024
const SUBAGENT_TIMEOUT_MS = 3_000
const READER_RETRY_MS = 30_000

const sendJson = (response: ServerResponse, status: number, body: unknown): void => {
  if (response.headersSent) { response.end(); return }
  const text = JSON.stringify(body)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(text)),
    'cache-control': 'no-store',
  })
  response.end(text)
}

const readJson = async (request: IncomingMessage): Promise<unknown> => {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new Error('request body too large')
    chunks.push(buffer)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

/** Races one reader call against a deadline; a hang or rejection both resolve undefined and just drop the enrichment. */
async function bounded<T>(promise: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), SUBAGENT_TIMEOUT_MS) })
  try {
    return await Promise.race([promise, deadline])
  } catch {
    return undefined
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

const assetsPath = (deps: BoardPanelDeps): string => {
  const candidates = [
    deps.assetsDir,
    fileURLToPath(new URL('../assets/board/', import.meta.url)),
    fileURLToPath(new URL('../../assets/board/', import.meta.url)),
  ].filter((directory): directory is string => typeof directory === 'string' && directory !== '')
  const found = candidates.find(directory => existsSync(join(directory, 'index.html')))
  if (!found) throw new Error('dsh-windows-superagent board web assets are missing from this package')
  return found
}

/**
 * Registers `/superagent-board/*` on the existing DSH web server. Data stays in this process: no second listener,
 * no second Cordis row, and no dependency on the old private board package. The returned function unregisters the route.
 */
export function registerBoardPanel(ctx: BoardPanelContext, deps: BoardPanelDeps): () => void {
  const now = deps.now ?? (() => new Date())
  const aliasFile = process.env.DSH_SUPERAGENT_ALIASES_FILE ?? join(deps.stateDir, 'aliases.json')
  const assets = assetsPath(deps)
  const subagents = deps.subagents
  const subagentCache = new Map<string, { at: number; value: TeamMemberInput['subagents'] }>()
  const readerSkip = new Map<string, number>()

  /** Adds running direct children to working members; a missing reader or a failing call simply omits the field. */
  const attachSubagents = async (roster: TeamInput): Promise<TeamInput> => {
    if (!subagents) return roster
    const members = await Promise.all((roster.members ?? []).map(async member => {
      if (member.state !== 'working' || !member.sessionId) return member
      const skipUntil = readerSkip.get(member.sessionId)
      if (skipUntil !== undefined && Date.now() < skipUntil) return member
      const cached = subagentCache.get(member.sessionId)
      if (cached && Date.now() - cached.at < 2000) return cached.value ? { ...member, subagents: cached.value } : member
      try {
        const entries = await bounded(subagents.listDescendants(member.sessionId))
        if (entries === undefined) {
          readerSkip.set(member.sessionId, Date.now() + READER_RETRY_MS)
          return member
        }
        readerSkip.delete(member.sessionId)
        const running = entries.filter(entry => entry.kind === 'child' &&
          (entry.parentId === member.sessionId || entry.depth === 1) && entry.activity === 'running' &&
          !String(entry.label ?? '').startsWith('Side: '))
        const value = running.length === 0 ? undefined : { running: running.length,
          items: running.slice(0, 12).map(entry => ({ id: entry.id, label: entry.label ?? '' })) }
        subagentCache.set(member.sessionId, { at: Date.now(), value })
        return value ? { ...member, subagents: value } : member
      } catch {
        return member
      }
    }))
    return { ...roster, members }
  }

  const snapshot = async (): Promise<{ data: BoardData; teamDown: boolean; boardDown: boolean }> => {
    let roster: TeamInput | null = null
    let board: BoardPayload | null = null
    try { roster = await deps.team() } catch { roster = null }
    if (roster) {
      try { roster = await attachSubagents(roster) } catch { /* keep the roster; tickets still render */ }
    }
    try { board = await deps.fetchBoard() } catch { board = null }
    const teamDown = roster === null
    const data = aggregate({ team: roster ?? DEFAULT_TEAM, board, now: now(), teamDown })
    return { data, teamDown, boardDown: data.degraded !== null }
  }

  const readAliases = async (): Promise<Record<string, string>> => {
    try {
      const parsed = JSON.parse(await readFile(aliasFile, 'utf8')) as unknown
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      const out: Record<string, string> = {}
      for (const [id, name] of Object.entries(parsed)) if (typeof name === 'string' && name.trim() !== '') out[id] = name.trim()
      return out
    } catch {
      return {}
    }
  }

  const aliasRoute = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (request.method === 'GET') { sendJson(response, 200, await readAliases()); return }
    if (request.method !== 'POST') { response.writeHead(405); response.end(); return }
    let body: { id?: unknown; name?: unknown }
    try {
      body = JSON.parse((await readRawBody(request)).toString('utf8')) as { id?: unknown; name?: unknown }
    } catch {
      sendJson(response, 400, { ok: false, message: 'invalid JSON' }); return
    }
    const id = typeof body.id === 'string' ? body.id.trim() : ''
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 40) : ''
    if (id === '' || name === '') { sendJson(response, 400, { ok: false, message: 'id and name are required' }); return }
    const aliases = await readAliases()
    aliases[id] = name
    try {
      await mkdir(dirname(aliasFile), { recursive: true })
      await writeFile(aliasFile, JSON.stringify(aliases, null, 2) + '\n', { mode: 0o600 })
    } catch {
      sendJson(response, 500, { ok: false, message: 'aliases file is not writable' }); return
    }
    sendJson(response, 200, aliases)
  }

  const readRawBody = async (request: IncomingMessage): Promise<Buffer> => {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
      size += buffer.length
      if (size > MAX_BODY_BYTES) throw new Error('request body too large')
      chunks.push(buffer)
    }
    return Buffer.concat(chunks)
  }

  const actionRoute = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (request.method !== 'POST') { response.writeHead(405); response.end(); return }
    let body: { kind?: unknown; ticketId?: unknown }
    try {
      body = await readJson(request) as { kind?: unknown; ticketId?: unknown }
    } catch {
      sendJson(response, 400, { ok: false, message: 'request body must be a JSON object' }); return
    }
    const kind = body.kind
    const ticketId = body.ticketId
    if (typeof kind !== 'string' || !['stop', 'retry', 'unfocus'].includes(kind) || typeof ticketId !== 'string' || ticketId === '') {
      sendJson(response, 400, { ok: false, message: 'kind must be stop, retry or unfocus, and ticketId is required' }); return
    }
    const result = await deps.action(kind, ticketId)
    sendJson(response, result.ok ? 200 : (result.code ?? 400), result)
  }

  const teamActionRoute = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    if (request.method !== 'POST') { response.writeHead(405); response.end(); return }
    let body: unknown
    try {
      body = await readJson(request)
    } catch {
      sendJson(response, 400, { ok: false, message: 'request body must be a JSON object' }); return
    }
    const record = body !== null && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null
    if (record === null || (record.action !== 'update' && record.action !== 'remove') || typeof record.id !== 'string' || record.id === '') {
      sendJson(response, 400, { ok: false, message: 'action must be update or remove, and id is required' }); return
    }
    try {
      if (record.action === 'update') {
        const patch: { name?: string; role?: string; brief?: string } = {}
        for (const field of ['name', 'role', 'brief'] as const) {
          const value = record[field]
          if (value === undefined) continue
          if (typeof value !== 'string') { sendJson(response, 400, { ok: false, message: `${field} must be a string` }); return }
          patch[field] = value
        }
        sendJson(response, 200, { ok: true, teammate: await deps.teamUpdate(record.id, patch) })
      } else {
        sendJson(response, 200, { ok: true, removed: await deps.teamRemove(record.id) })
      }
    } catch (error) {
      if (!(error instanceof UserError)) throw error
      sendJson(response, error.missing ? 404 : 409, { ok: false, message: error.message })
    }
  }

  const assetTypes: Record<string, string> = {
    '/': 'text/html; charset=utf-8', '/index.html': 'text/html; charset=utf-8',
    '/app.js': 'text/javascript; charset=utf-8', '/tokens.css': 'text/css; charset=utf-8',
  }

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const rawPath = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    const pathname = rawPath.replace(/^\/superagent-board/, '') || '/'
    if (pathname === '/alias') { await aliasRoute(request, response); return }
    if (pathname === '/alias.json' || pathname === '/aliases.json') {
      if (request.method !== 'GET') { response.writeHead(405); response.end(); return }
      sendJson(response, 200, await readAliases()); return
    }
    if (pathname === '/action') { await actionRoute(request, response); return }
    if (pathname === '/team/action') { await teamActionRoute(request, response); return }
    if (request.method !== 'GET') { response.writeHead(405); response.end(); return }
    if (pathname === '/board.json') {
      const view = await snapshot()
      sendJson(response, 200, view.data); return
    }
    if (pathname === '/team.json') {
      const view = await snapshot()
      const teamView: TeamView = { generatedAt: view.data.generatedAt, main: view.data.main, members: view.data.members,
        workers: view.data.workers, teamDown: view.teamDown, boardDown: view.boardDown }
      sendJson(response, 200, teamView); return
    }
    if (pathname === '/work.json') { sendJson(response, 200, []); return }
    if (pathname === '/healthz') { sendJson(response, 200, { ok: true, service: 'superagent-board' }); return }
    const assetPath = Object.prototype.hasOwnProperty.call(assetTypes, pathname) ? pathname : '/'
    try {
      const data = await readFile(join(assets, assetPath === '/' ? 'index.html' : assetPath.slice(1)))
      response.writeHead(200, { 'content-type': assetTypes[assetPath], 'content-length': String(data.length), 'cache-control': 'no-store' })
      response.end(data)
    } catch {
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); response.end('board asset not found')
    }
  }

  const handler = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    try {
      await handle(request, response)
    } catch {
      if (!response.headersSent) sendJson(response, 500, { ok: false, message: 'board route failed' })
      else response.destroy()
    }
  }

  return ctx.webServer.register({ kind: 'prefix', path: '/superagent-board', handler })
}
