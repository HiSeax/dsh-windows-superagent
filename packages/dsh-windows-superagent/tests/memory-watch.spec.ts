// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { MEMWATCH_THRESHOLD_BYTES, SNOOZE_MS, draftText, isSuperagentWorkspace, shouldPrompt } from '../src/client/memory-watch.tsx'

const base = {
  heapBytes: 1,
  running: false as boolean | undefined,
  draft: '',
  dragging: false,
  snoozedUntil: 0,
  forced: false,
  workspace: true,
  now: 1_700_000_000_000,
}

afterEach(() => { localStorage.clear() })

describe('memory watchdog', () => {
  it('uses a 1.6 GiB threshold, backed by measured idle/peak memory', () => {
    expect(MEMWATCH_THRESHOLD_BYTES).toBe(Math.round(1.6 * 1024 ** 3))
    expect(SNOOZE_MS).toBe(30 * 60_000)
    expect(shouldPrompt({ ...base, heapBytes: MEMWATCH_THRESHOLD_BYTES - 1 })).toBe(false)
    expect(shouldPrompt({ ...base, heapBytes: MEMWATCH_THRESHOLD_BYTES })).toBe(true)
  })

  it('only prompts in the superagent state workspace', () => {
    expect(isSuperagentWorkspace('C:\\Users\\xiao\\.dsh\\state\\superagent')).toBe(true)
    expect(isSuperagentWorkspace('C:/Users/xiao/.dsh/state/superagent')).toBe(true)
    expect(isSuperagentWorkspace('C:\\Users\\xiao\\.dsh\\state\\superagent\\work\\x')).toBe(false)
    expect(isSuperagentWorkspace('C:\\Projects\\superagent')).toBe(false)
    expect(isSuperagentWorkspace(undefined)).toBe(false)
  })

  it('stays quiet while streaming, dragging, drafting or snoozed', () => {
    expect(shouldPrompt({ ...base, forced: true, running: true })).toBe(false)
    expect(shouldPrompt({ ...base, forced: true, running: undefined })).toBe(false)
    expect(shouldPrompt({ ...base, forced: true, dragging: true })).toBe(false)
    expect(shouldPrompt({ ...base, forced: true, draft: '  未发送  ' })).toBe(false)
    expect(shouldPrompt({ ...base, forced: true, snoozedUntil: base.now + 1, now: base.now })).toBe(false)
    expect(shouldPrompt({ ...base, forced: true, snoozedUntil: base.now - 1, now: base.now })).toBe(true)
    expect(shouldPrompt({ ...base, forced: true, workspace: false })).toBe(false)
  })

  it('reads the persisted draft defensively', () => {
    expect(draftText(null)).toBe('')
    expect(draftText('{}')).toBe('')
    expect(draftText('not json')).toBe('')
    expect(draftText(JSON.stringify({ draft: { text: 'hello' } }))).toBe('hello')
    expect(draftText(JSON.stringify({ draft: { text: 7 } }))).toBe('')
  })
})
