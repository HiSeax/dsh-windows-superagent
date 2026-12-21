/** Outbox delivery when processing is paused or a Source kind registers late. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { OutboundMessage } from '../src/core/index.ts'
import { Commands } from '../src/infra/commands.ts'
import { RetryLater } from '../src/sources/host.ts'
import type { SourceKind } from '../src/sources/kind.ts'
import { feishu, startRuntime, type Host } from './fixtures/host.ts'

let h: Host
beforeEach(async () => { h = await startRuntime() })
afterEach(async () => { await h.stop() })
async function at(ms: number) {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ms })
  try { await h.runtime.pump(); await h.runtime.sendReplies() } finally { vi.useRealTimers() }
}

it('holds every message while processing is paused, and sends it once processing resumes', async () => {
  const lark = vi.mocked(Commands.prototype.lark)
  await h.runtime.settings.pause(true, 'panel')
  lark.mockClear()
  h.runtime.outbox.send({ id: 'held', channel: feishu('1', 'x').channel!, text: '已合并。', kind: 'notice' })
  await h.runtime.sendReplies()
  expect([h.runtime.outbox.status('held'), lark.mock.calls.length]).toEqual(['pending', 0])
  await h.runtime.settings.pause(false, 'panel')
  await h.runtime.pump(); await h.runtime.sendReplies()
  expect(h.runtime.outbox.status('held')).toBe('sent')
  expect(JSON.stringify(lark.mock.calls)).toContain('已合并。')
})

it('keeps a message for a Source that is not installed waiting, and sends it once the Source\'s kind registers', async () => {
  const sent: OutboundMessage[] = []
  const probe: SourceKind<Record<string, never>> = { kind: 'probe', title: { zh: '探针', en: 'Probe' }, description: { zh: '', en: '' }, health: [],
    schema: z.object({}).strict(), fields: [],
    channel: { send: async (_host, message) => { sent.push(message); return 'sent' }, link: () => ({ url: '', label: { zh: '探针', en: 'Probe' } }) } }
  h.runtime.outbox.send({ id: 'waiting', channel: { source: 'probe', thread: 'probe:1', address: {} }, text: 'Done', kind: 'reply' })
  await h.runtime.sendReplies()
  expect([h.runtime.outbox.status('waiting'), h.runtime.health.reply?.state]).toEqual(['pending', 'ready'])
  h.runtime.sources.register(probe)
  // A message whose Source was not installed is tried again after 5 seconds.
  await at(5000)
  expect([h.runtime.outbox.status('waiting'), sent.map(message => message.id)]).toEqual(['sent', ['waiting']])
})

it('keeps a deferred reply queued without a failure, and wakes only the named channel when its window reopens', async () => {
  let closed = true
  const sent: OutboundMessage[] = []
  const probe: SourceKind<Record<string, never>> = { kind: 'probe', title: { zh: '探针', en: 'Probe' }, description: { zh: '', en: '' }, health: [],
    schema: z.object({}).strict(), fields: [],
    channel: { send: async (_host, message) => {
      if (message.channel.address.userId === 'u-closed' && closed) throw new RetryLater('push window closed', 30 * 60_000)
      sent.push(message); return 'sent'
    }, link: () => ({ url: '', label: { zh: '探针', en: 'Probe' } }) } }
  h.runtime.sources.register(probe)
  const channel = (userId: string) => ({ source: 'probe', thread: `probe:${userId}`, address: { userId } })
  h.runtime.outbox.send({ id: 'first', channel: channel('u-closed'), text: 'One', kind: 'reply' })
  h.runtime.outbox.send({ id: 'second', channel: channel('u-other'), text: 'Two', kind: 'reply' })
  await h.runtime.sendReplies()
  expect([h.runtime.outbox.status('first'), h.runtime.outbox.status('second'), sent.map(message => message.id)])
    .toEqual(['pending', 'sent', ['second']])
  expect(h.runtime.store.db.prepare("SELECT attempts FROM effect WHERE kind = 'reply' AND key = 'first'").get()).toEqual({ attempts: 0 })
  // The deferred reply waits out its Channel's delay instead of the generic 5-second reply retry.
  await at(5000)
  expect(sent.map(message => message.id)).toEqual(['second'])
  expect([h.runtime.outbox.status('first'), h.runtime.health.reply?.state]).toEqual(['pending', 'ready'])
  closed = false
  // Waking another address leaves the reply waiting; the Source context's retryReplies wakes its own address at once.
  h.runtime.context({ kind: 'probe', health: [] }).retryReplies?.({ source: 'probe', address: { userId: 'u-other' } })
  await h.runtime.sendReplies()
  expect(sent.map(message => message.id)).toEqual(['second'])
  h.runtime.context({ kind: 'probe', health: [] }).retryReplies?.({ source: 'probe', address: { userId: 'u-closed' } })
  await h.runtime.sendReplies()
  expect([h.runtime.outbox.status('first'), sent.map(message => message.id)]).toEqual(['sent', ['second', 'first']])
})
