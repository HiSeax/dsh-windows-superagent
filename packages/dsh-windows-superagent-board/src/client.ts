/** Browser half: contributes the 看板 panel to the DSH sidebar and opens a roster teammate's Session on demand. */
import { createElement, useEffect, type ReactElement } from 'react'
import { INTERNAL_SESSION_SELECTOR, wrapSessionsList, type SessionsServiceLike } from './shared/internal-sessions.ts'

export const name = 'dsh-windows-superagent-board'

/** DSH 0.4 core slots host the panel; `layout` opens it from quick entries and `sidebarRightTabs` adds the guide card. */
export const inject = ['slots', 'layout', 'sidebarRightTabs', 'uiWorkspace', 'sessions']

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

interface LayoutService {
  selectPanel(id: string): void
}

interface SidebarRightTabsService {
  register(definition: Record<string, unknown>): () => void
}

export interface BoardClientContext {
  slots: SlotsService
  layout?: LayoutService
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

/**
 * A launcher outside the collapsible sidebar. The sidebar (and its whole panel list) disappears in a collapsed window
 * or a closed narrow-width drawer; this compact top-center entry keeps the board reachable in those contexts too.
 */
function BoardQuickEntry({ ctx }: { ctx: BoardClientContext }): ReactElement {
  return createElement('button', {
    type: 'button',
    'aria-label': '打开看板',
    title: '打开看板',
    onClick: () => {
      try { ctx.layout?.selectPanel(BOARD_TAB_ID) } catch { /* not registered yet; the normal sidebar entry follows the slot declaration */ }
    },
    style: {
      position: 'absolute', top: 8, left: '50%', transform: 'translateX(-50%)', zIndex: 25, pointerEvents: 'auto',
      height: 26, padding: '0 12px', borderRadius: 999, border: '1px solid rgba(127,127,127,.35)',
      background: 'rgba(255,255,255,.94)', color: '#3d4350', font: 'inherit', fontSize: 12, lineHeight: '24px',
      boxShadow: '0 2px 8px rgba(0,0,0,.12)', cursor: 'pointer',
    },
  }, '看板')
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
  slots.inject('shell.overlay', () => slots.register({ name: 'shell.overlay', id: 'superagent-board-quick', order: 29 }, () => createElement(BoardQuickEntry, { ctx })))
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
