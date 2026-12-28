// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyBoard, markedSnapshot, wrapSessionsList, type SessionsServiceLike } from '../src/client/board.ts'

const workerRow = { id: 'worker-T1', origin: 'chat' }
const chatRow = { id: 'chat-1', origin: 'chat' }

afterEach(() => { document.head.innerHTML = '' })

describe('merged board client', () => {
  it('marks only ticket-worker rows for the core sidebar and search', () => {
    const snapshot = { byId: { 'worker-T1': workerRow, 'chat-1': chatRow } }
    const marked = markedSnapshot(snapshot)
    expect(marked.byId['worker-T1']).toEqual({ id: 'worker-T1', origin: 'subagent' })
    expect(marked.byId['chat-1']).toBe(chatRow)
    expect(markedSnapshot({ byId: { 'chat-1': chatRow } }).byId['chat-1']).toBe(chatRow)
  })

  it('rebinds the sessions list through a reversible proxy', () => {
    const original = { getSnapshot: () => ({ byId: { 'worker-T1': workerRow } }), subscribe: () => () => {} }
    const sessions: SessionsServiceLike = { list: original }
    const restore = wrapSessionsList(sessions)
    expect(sessions.list).not.toBe(original)
    expect(sessions.list.getSnapshot().byId['worker-T1']).toEqual({ id: 'worker-T1', origin: 'subagent' })
    restore()
    expect(sessions.list).toBe(original)
  })

  it('registers the board sidebar, main panel and optional right-sidebar guide tab without changing the Superagent ids', () => {
    const entries: Array<{ options: Record<string, unknown> }> = []
    const rightTabs: Array<Record<string, unknown>> = []
    const effects: Array<() => void> = []
    const disposeRight = vi.fn()
    const list = { getSnapshot: () => ({ byId: { 'worker-T1': workerRow, 'chat-1': chatRow } }), subscribe: () => () => {} }
    const ctx = {
      slots: {
        inject: (_name: string, callback: () => (() => void) | void) => callback(),
        register: (options: Record<string, unknown>) => { entries.push({ options }); return () => {} },
      },
      uiWorkspace: { openSession: vi.fn() },
      sessions: { list },
      effect: (factory: () => () => void) => { effects.push(factory()) },
      get: (name: string) => name === 'sidebarRightTabs' ? { register: (definition: Record<string, unknown>) => { rightTabs.push(definition); return disposeRight } } : undefined,
    }
    applyBoard(ctx as never)
    expect(entries.map(entry => entry.options)).toEqual([
      expect.objectContaining({ name: 'sidebar.panellist', id: 'superagent-board', order: 29, label: '看板' }),
      expect.objectContaining({ name: 'main', key: 'superagent-board' }),
      expect.objectContaining({ name: 'sidebar.right.pane.tab', key: 'dsh-windows-superagent-board/right' }),
    ])
    expect(rightTabs[0]).toMatchObject({ id: 'dsh-windows-superagent-board/right', kind: 'superagent-board' })
    expect(rightTabs[0]!.guide).toEqual([expect.objectContaining({ id: 'board', order: 15 })])
    expect(document.querySelector('style[data-dsh-superagent="hide-worker-sessions"]')?.textContent).toContain('[data-row-key^="session:worker-"]')
    expect((ctx.sessions as SessionsServiceLike).list.getSnapshot().byId['worker-T1']).toEqual({ id: 'worker-T1', origin: 'subagent' })
    expect((ctx.sessions as SessionsServiceLike).list.getSnapshot().byId['chat-1']).toBe(chatRow)
    for (const dispose of effects) dispose()
    expect(disposeRight).toHaveBeenCalledOnce()
    expect(document.querySelector('style[data-dsh-superagent="hide-worker-sessions"]')).toBeNull()
  })

  it('still registers the sidebar and main panel when the optional right-sidebar service is absent', () => {
    const entries: Array<Record<string, unknown>> = []
    const ctx = {
      slots: { inject: (_name: string, callback: () => void) => callback(), register: (options: Record<string, unknown>) => { entries.push(options); return () => {} } },
      effect: vi.fn(),
      get: () => undefined,
    }
    applyBoard(ctx as never)
    expect(entries.map(option => option.name)).toEqual(['sidebar.panellist', 'main'])
    expect(ctx.effect).toHaveBeenCalledOnce()
  })
})
