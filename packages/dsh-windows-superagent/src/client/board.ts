/** Browser half of the merged board: sidebar and main slots, the right-sidebar guide tab, and worker-row filtering. */
import { createElement, useEffect, type ReactElement } from 'react'

export const BOARD_TAB_ID = 'superagent-board'
/** The right-sidebar tab type; its guide card is visible even while the left sidebar is hidden or a right panel is fullscreen. */
const BOARD_RIGHT_TAB_ID = 'dsh-windows-superagent-board/right'

/** One Session list row as this filter sees it: durable identity and coarse origin. */
export interface SessionListRowLike {
  readonly id?: string
  readonly origin?: string
}
/** The Session list snapshot slice the filter marks; every other field passes through untouched. */
export interface SessionListSnapshotLike {
  readonly byId: Readonly<Record<string, SessionListRowLike>>
  readonly [key: string]: unknown
}
/** The `sessions.list` snapshot store slice this filter wraps (the real store is richer). */
export interface SessionListStoreLike {
  getSnapshot(): SessionListSnapshotLike
  subscribe(listener: () => void): () => void
  readonly [key: string]: unknown
}
/** The client `sessions` service slice this filter wraps (the real service is richer). */
export interface SessionsServiceLike { readonly list: SessionListStoreLike }

/** dsh-windows-superagent prefixes its ticket-worker Session ids with this (`worker-<ticketId>`). */
export const INTERNAL_SESSION_PREFIX = 'worker-'
/** The stable Workspace-sidebar row key of a worker Session: the browse list keys rows `session:<sessionId>`. */
export const INTERNAL_SESSION_SELECTOR = '[data-row-key^="session:worker-"]'

/** Whether one Session list row is a dsh-windows-superagent ticket worker. */
export function isInternalSessionRow(row: SessionListRowLike): boolean {
  return typeof row.id === 'string' && row.id.startsWith(INTERNAL_SESSION_PREFIX)
}

/** Marks every worker row with the coarse `subagent` origin; every other row is passed through by reference. */
export function markedSnapshot<S extends SessionListSnapshotLike>(snapshot: S): S {
  let marked = false
  const byId: Record<string, SessionListRowLike> = {}
  for (const [id, row] of Object.entries(snapshot.byId)) {
    if (row !== undefined && isInternalSessionRow(row) && row.origin !== 'subagent') {
      byId[id] = { ...row, origin: 'subagent' }
      marked = true
    } else {
      byId[id] = row
    }
  }
  return marked ? { ...snapshot, byId } as S : snapshot
}

/**
 * Rebinds the sessions service's `list` store to a proxy that serves `markedSnapshot` of the real snapshot.
 * Every other store member forwards to the real store; every failure mode declines and leaves the service as it was.
 */
export function wrapSessionsList(sessions: SessionsServiceLike | undefined): () => void {
  const decline = (reason: string): (() => void) => {
    console.info(`[dsh-windows-superagent] ${reason}; worker sessions stay visible to search`)
    return () => {}
  }
  if (sessions === undefined || sessions === null) return decline('the sessions service is absent')
  const descriptor = Object.getOwnPropertyDescriptor(sessions, 'list')
  if (descriptor === undefined || descriptor.get !== undefined || descriptor.set !== undefined || descriptor.configurable === false) {
    return decline('sessions.list is not a rebindable data property')
  }
  const store = descriptor.value as SessionListStoreLike | undefined
  if (store === null || typeof store !== 'object' || typeof store.getSnapshot !== 'function' || typeof store.subscribe !== 'function') {
    return decline('sessions.list is not a snapshot store')
  }
  let last: SessionListSnapshotLike | undefined
  let marked: SessionListSnapshotLike | undefined
  const proxy = new Proxy(store, {
    get(target, property) {
      if (property === 'getSnapshot') {
        return () => {
          const current = target.getSnapshot()
          if (current !== last) { last = current; marked = markedSnapshot(current) }
          return marked ?? current
        }
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? (value as (...args: never[]) => unknown).bind(target) : value
    },
  })
  try {
    Object.defineProperty(sessions, 'list', { get: () => proxy, configurable: true, enumerable: descriptor.enumerable })
  } catch (error) {
    return decline(`could not rebind sessions.list (${String(error)})`)
  }
  console.info('[dsh-windows-superagent] ticket worker sessions are hidden from the session list and search')
  return () => {
    try { Object.defineProperty(sessions, 'list', descriptor) }
    catch (error) { console.info(`[dsh-windows-superagent] could not restore sessions.list (${String(error)})`) }
  }
}

function hideInternalSessionRows(): () => void {
  if (typeof document === 'undefined') return () => {}
  const style = document.createElement('style')
  style.dataset.dshSuperagent = 'hide-worker-sessions'
  style.textContent = INTERNAL_SESSION_SELECTOR + '{display:none!important}'
  document.head.appendChild(style)
  return () => { style.remove() }
}

interface SlotsService {
  inject(name: string, callback: () => (() => void) | void): (() => void) | void
  register<P>(options: Record<string, unknown>, component: (props: P) => ReactElement): () => void
}
interface WorkspaceService { openSession(id: string): void }
interface SidebarRightTabsService { register(definition: Record<string, unknown>): () => void }

export interface BoardClientContext {
  slots: SlotsService
  uiWorkspace?: WorkspaceService
  sessions?: SessionsServiceLike
  effect?: (factory: () => () => void) => void
  /** Service lookup that does not require `sidebarRightTabs` in this client's static inject list. */
  get?: (name: string) => unknown
}

function BoardTab({ ctx }: { ctx: BoardClientContext }): ReactElement {
  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (event.origin !== window.location.origin) return
      const data = event.data as { type?: unknown; id?: unknown } | null
      if (data !== null && typeof data === 'object' && data.type === 'open-session' && typeof data.id === 'string') {
        try { ctx.uiWorkspace?.openSession(data.id) } catch { /* the session may not be listed; the board keeps working */ }
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [ctx])
  return createElement('iframe', {
    title: '看板',
    src: '/superagent-board/',
    style: { display: 'block', width: '100%', height: '100%', border: 0, background: '#f5f5f7' },
  })
}

function BoardTabIcon({ size }: { size: number }): ReactElement {
  return createElement('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    createElement('path', { d: 'M12 3 2.5 8 12 13l9.5-5L12 3z' }),
    createElement('path', { d: 'M2.5 16 12 21l9.5-5' }),
    createElement('path', { d: 'M2.5 12 12 17l9.5-5' }))
}

/**
 * Registers the 0.4 board entries on the same client factory as the Superagent panel. The sidebar and main
 * registrations stay independent so a temporary collapse of the main slot cannot remove the sidebar entrance.
 */
export function applyBoard(ctx: BoardClientContext): void {
  const unhide = hideInternalSessionRows()
  const unmark = wrapSessionsList(ctx.sessions)
  const slots = ctx.slots
  slots.inject('sidebar.panellist', () => slots.register({ name: 'sidebar.panellist', id: BOARD_TAB_ID, order: 29, label: '看板' }, BoardTabIcon))
  slots.inject('main', () => slots.register({ name: 'main', key: BOARD_TAB_ID }, () => createElement(BoardTab, { ctx })))
  // Cordis forbids property access on a service absent from `inject`; get() can still read an optional service.
  const rightTabs = ctx.get?.('sidebarRightTabs') as SidebarRightTabsService | undefined
  const disposeRightTab = rightTabs?.register({
    id: BOARD_RIGHT_TAB_ID, kind: BOARD_TAB_ID, title: () => '看板',
    guide: [{ id: 'board', order: 15, title: () => '看板', description: () => '查看团队任务板（成员、工单与后台任务）', icon: BoardTabIcon }],
  })
  if (rightTabs) {
    slots.inject('sidebar.right.pane.tab', () => slots.register({ name: 'sidebar.right.pane.tab', key: BOARD_RIGHT_TAB_ID }, () => createElement(BoardTab, { ctx })))
  }
  if (ctx.effect === undefined) {
    void unhide
    void unmark
  } else {
    ctx.effect(() => () => {
      disposeRightTab?.()
      unmark()
      unhide()
    })
  }
}
