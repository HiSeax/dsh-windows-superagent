/** Renderer memory watchdog: a manual, dismissible refresh prompt for the superagent workspace only. */
import { useEffect, useRef, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { T } from './text.ts'

type ClientContext = Context & { sessions: ISessions }

/** Prompt at 1.6 GiB: measured desktop idle is 1.1–1.3 GB and the switch peak is 2.2 GB. */
export const MEMWATCH_THRESHOLD_BYTES = Math.round(1.6 * 1024 ** 3)
export const SNOOZE_MS = 30 * 60_000
const POLL_MS = 10_000
const FIRST_POLL_MS = 10_000
const FORCE_KEY = 'dshSuperagent.memWatchForce'
const SNOOZE_KEY = 'dshSuperagent.memWatchSnoozedAt'
const CURRENT_KEY = 'dsh.sessions.current'

/** True only for the superagent state workspace, never for another session's workspace. */
export function isSuperagentWorkspace(cwd: string | undefined): boolean {
  if (!cwd) return false
  return /[\\/]state[\\/]superagent$/i.test(cwd.replace(/\\/g, '/'))
}

/** Read the draft text DSH persists for a session, tolerating absent or malformed state. */
export function draftText(raw: string | null): string {
  if (!raw) return ''
  try {
    const value: unknown = JSON.parse(raw)
    if (value && typeof value === 'object' && 'draft' in value) {
      const draft = (value as { draft?: { text?: unknown } }).draft
      return typeof draft?.text === 'string' ? draft.text : ''
    }
  } catch { /* malformed persisted state is treated as no draft */ }
  return ''
}

export interface WatchInput {
  heapBytes: number
  running: boolean | undefined
  draft: string
  dragging: boolean
  snoozedUntil: number
  forced: boolean
  workspace: boolean
  now?: number
}

/** Fail-closed decision: prompt only when idle, undragged, draft-free and in the right workspace. */
export function shouldPrompt(input: WatchInput): boolean {
  const now = input.now ?? Date.now()
  if (!input.workspace || input.dragging) return false
  if (input.running !== false) return false
  if (input.draft.trim().length > 0) return false
  if (now < input.snoozedUntil) return false
  return input.forced || input.heapBytes >= MEMWATCH_THRESHOLD_BYTES
}

function heapBytes(): number {
  const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory
  return Math.round(memory?.usedJSHeapSize ?? 0)
}

function storedSessionId(): string | undefined {
  try {
    const raw = localStorage.getItem(CURRENT_KEY)
    if (!raw) return undefined
    const value: unknown = JSON.parse(raw)
    if (value && typeof value === 'object' && 'sessionId' in value) {
      const id = (value as { sessionId?: unknown }).sessionId
      return typeof id === 'string' ? id : undefined
    }
  } catch { /* absent state means no current session */ }
  return undefined
}

/** Frame-wide overlay entry; registers no global side effects and never auto-refreshes. */
export function MemoryWatch({ ctx, t }: { ctx: ClientContext; t: T }) {
  const [shown, setShown] = useState(false)
  const [bytes, setBytes] = useState(0)
  const dragging = useRef(false)

  useEffect(() => {
    let start: { x: number; y: number } | undefined
    const down = (event: PointerEvent) => { start = { x: event.clientX, y: event.clientY } }
    const move = (event: PointerEvent) => {
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) dragging.current = true
    }
    const up = () => { start = undefined; dragging.current = false }
    const dragStart = () => { dragging.current = true }
    const dragEnd = () => { dragging.current = false }
    document.addEventListener('pointerdown', down)
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerup', up)
    document.addEventListener('pointercancel', up)
    document.addEventListener('dragstart', dragStart)
    document.addEventListener('dragend', dragEnd)
    return () => {
      document.removeEventListener('pointerdown', down)
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerup', up)
      document.removeEventListener('pointercancel', up)
      document.removeEventListener('dragstart', dragStart)
      document.removeEventListener('dragend', dragEnd)
    }
  }, [])

  useEffect(() => {
    const check = () => {
      const id = storedSessionId()
      const summary = id ? ctx.sessions.list.getSnapshot()?.byId?.[id as never] : undefined
      const snoozedAt = Number(localStorage.getItem(SNOOZE_KEY) ?? 0)
      const current = {
        heapBytes: heapBytes(),
        running: summary?.running,
        draft: draftText(id ? localStorage.getItem(`dsh.conversation.${id}`) : null),
        dragging: dragging.current,
        snoozedUntil: Number.isFinite(snoozedAt) ? snoozedAt + SNOOZE_MS : 0,
        forced: localStorage.getItem(FORCE_KEY) === '1',
        workspace: isSuperagentWorkspace(summary?.cwd),
      }
      setBytes(current.heapBytes)
      setShown(shouldPrompt(current))
    }
    const first = window.setTimeout(check, FIRST_POLL_MS)
    const timer = window.setInterval(check, POLL_MS)
    return () => { window.clearTimeout(first); window.clearInterval(timer) }
  }, [ctx])

  if (!shown) return null
  const later = () => {
    localStorage.setItem(SNOOZE_KEY, String(Date.now()))
    setShown(false)
  }
  return <div data-testid="superagent-memwatch" role="status"
    style={{ position: 'fixed', right: 16, bottom: 16, zIndex: 2147483000, maxWidth: 360, pointerEvents: 'auto',
      boxSizing: 'border-box', padding: 12, borderRadius: 12, font: '13px/1.5 inherit',
      background: 'var(--dsw-alias-bg-layer-2, #fff)', color: 'var(--dsw-alias-label-primary, #222)',
      border: '1px solid var(--dsw-alias-border-l3, #bbb)', boxShadow: '0 8px 28px rgba(0,0,0,.18)' }}>
    <div style={{ fontWeight: 600 }}>{t('memWatch.title')}</div>
    <div style={{ marginTop: 6 }}>{t('memWatch.body', { gb: (bytes / 1024 ** 3).toFixed(1) })}</div>
    <div style={{ marginTop: 4, opacity: 0.75 }}>{t('memWatch.warning')}</div>
    <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 10 }}>
      <button type="button" data-testid="memwatch-later" onClick={later} style={{ padding: '4px 10px', cursor: 'pointer' }}>{t('memWatch.later')}</button>
      <button type="button" data-testid="memwatch-refresh" onClick={() => window.location.reload()}
        style={{ padding: '4px 10px', cursor: 'pointer', background: 'var(--dsw-alias-button-primary-fill, #4176e6)', color: 'var(--dsw-alias-label-primary-foreground, #fff)', border: 0, borderRadius: 6 }}>
        {t('memWatch.refresh')}
      </button>
    </div>
  </div>
}
