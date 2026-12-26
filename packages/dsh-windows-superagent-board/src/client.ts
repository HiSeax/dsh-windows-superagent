/** Browser half: contributes the 看板 panel to the DSH sidebar and opens a roster teammate's Session on demand. */
import { createElement, useEffect, type ReactElement } from 'react'
import { INTERNAL_SESSION_SELECTOR, wrapSessionsList, type SessionsServiceLike } from './shared/internal-sessions.ts'

export const name = 'dsh-windows-superagent-board'

/** DSH 0.4 core slots host the panel; `sidebarRightTabs` adds the right-sidebar guide card. */
export const inject = ['slots', 'sidebarRightTabs', 'uiWorkspace', 'sessions']

/** Sidebar/main slot id. Keep it distinct from the `superagent` management panel id. */
export const BOARD_TAB_ID = 'superagent-board'

/** The right-sidebar tab type; its guide card is visible even while the left sidebar is hidden or a right panel is fullscreen. */
const BOARD_RIGHT_TAB_ID = 'dsh-windows-superagent-board/right'

/**
 * Sessions dsh-windows-superagent creates for ticket workers. The core Session API has no hidden/system flag (only the
 * subagent origin is filtered), so two client-side layers hide them, each failing open on its own: the Workspace
 * sidebar's stable row key gets a display:none style rule (the floor — any row the list still renders stays
 * invisible), and `wrapSessionsList` marks worker rows with the coarse `subagent` origin the core sidebar and
 * search already hide. Including sessions that already exist and any future one; the persisted Session and its
 * agent stay intact.
 */
function hideInternalSessionRows(): () => void {
  if (typeof document === 'undefined') return () => {}
  const style = document.createElement('style')
  style.dataset.dshSuperagent = 'hide-worker-sessions'
  style.textContent = INTERNAL_SESSION_SELECTOR + '{display:none!important}'
  document.head.appendChild(style)
  return () => { style.remove() }
}

interface SlotsService {
  inject(name: string, callback: () => () => void): () => void
  register<P>(options: Record<string, unknown>, component: (props: P) => ReactElement): () => void
}

interface WorkspaceService {
  openSession(id: string): void
}

interface SidebarRightTabsService {
  register(definition: Record<string, unknown>): () => void
}

export interface BoardClientContext {
  slots: SlotsService
  sidebarRightTabs?: SidebarRightTabsService
  uiWorkspace?: WorkspaceService
  /** The client `sessions` service; the board marks its worker rows for the list filter. */
  sessions?: SessionsServiceLike
  effect?: (factory: () => () => void) => void
}

/**
 * The panel body: a full-height iframe. The page owns its data (the board server reads superagent's `/team` roster and
 * `board.json` with the board token), so the shell posts nothing down; it only relays the member menu's open-session.
 */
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

/** Sidebar icon: stacked task layers. */
function BoardTabIcon({ size }: { size: number }): ReactElement {
  return createElement('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    createElement('path', { d: 'M12 3 2.5 8 12 13l9.5-5L12 3z' }),
    createElement('path', { d: 'M2.5 16 12 21l9.5-5' }),
    createElement('path', { d: 'M2.5 12 12 17l9.5-5' }))
}

/** Register the 0.4 sidebar entry and its main panel, plus the session-list cleanup. */
export function apply(ctx: BoardClientContext): void {
  const unhide = hideInternalSessionRows()
  const unmark = wrapSessionsList(ctx.sessions)
  const slots = ctx.slots
  // Register both surface entry points directly with their owning slot. Nesting the launcher under `main` would let a
  // temporary collapse of the main slot also remove the sidebar entrance; the sidebar should stay discoverable.
  slots.inject('sidebar.panellist', () => slots.register({ name: 'sidebar.panellist', id: BOARD_TAB_ID, order: 29, label: '看板' }, BoardTabIcon))
  slots.inject('main', () => slots.register({ name: 'main', key: BOARD_TAB_ID }, () => createElement(BoardTab, { ctx })))
  const disposeRightTab = ctx.sidebarRightTabs?.register({
    id: BOARD_RIGHT_TAB_ID, kind: BOARD_TAB_ID, title: () => '看板',
    guide: [{ id: 'board', order: 15, title: () => '看板', description: () => '查看团队任务板（成员、工单与后台任务）', icon: BoardTabIcon }],
  })
  slots.inject('sidebar.right.pane.tab', () => slots.register({ name: 'sidebar.right.pane.tab', key: BOARD_RIGHT_TAB_ID }, () => createElement(BoardTab, { ctx })))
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
