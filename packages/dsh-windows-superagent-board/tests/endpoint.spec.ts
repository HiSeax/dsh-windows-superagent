/** The board's superagent origin must follow the instance state directory, never the production port by accident. */
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { superagentOrigin } from '../src/server.ts'

const saved = { ...process.env }
afterEach(() => {
  process.env = { ...saved }
})

it('reads the endpoint published in an isolated state directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-board-endpoint-'))
  writeFileSync(join(dir, 'board-endpoint.json'), JSON.stringify({ url: 'http://127.0.0.1:12345' }))
  process.env.DSH_SUPERAGENT_STATE_DIR = dir
  delete process.env.DSH_SUPERAGENT_ORIGIN
  expect(superagentOrigin()).toBe('http://127.0.0.1:12345')
})

it('prefers an explicit origin and strips a trailing slash', () => {
  process.env.DSH_SUPERAGENT_ORIGIN = 'http://127.0.0.1:18083/'
  expect(superagentOrigin()).toBe('http://127.0.0.1:18083')
})

it('does not fall back to production 8916 for a non-default isolated home', () => {
  const dir = mkdtempSync(join(tmpdir(), 'superagent-board-empty-'))
  process.env.DSH_SUPERAGENT_STATE_DIR = dir
  delete process.env.DSH_SUPERAGENT_ORIGIN
  expect(() => superagentOrigin()).toThrow(/board endpoint is unavailable/)
})
