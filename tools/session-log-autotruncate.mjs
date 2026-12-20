#!/usr/bin/env node
/**
 * Auto-truncate oversized DSH session logs (> 30 MiB) without changing the
 * current model-visible surface.
 *
 * Truncation rule (2026-12-20, surface-preserving repair):
 *   - trigger when the on-disk session.v4.jsonl.zstd exceeds 30 MiB
 *   - replay the DSH surface (append/replace operations) to obtain the exact
 *     current context nodes; preserve every structural/relationship/state event
 *     (turn/step skeleton, compaction start/summary/end/prune, request/header,
 *     retries, commands, current-surface messages, system prompt, titles, etc.)
 *   - only message bodies that are NOT on the final surface are replaced with a
 *     short "[truncated]" stub; off-surface assistant messages keep only their
 *     tool-call blocks (with tool-call ids) while their provider stream is
 *     emptied; off-surface tool/call arguments become "{}"; image/offload records
 *     keep only targets on the final surface; system/current-surface messages are
 *     left untouched
 *   - seq positions and event count never change; this replaces the old raw
 *     "recent 20 MiB frame tail" cut that replayed compaction-shadowed messages
 *     and overflowed the model context
 *   - validate the original/shrunk/packed logs with three layers: DSH catalog
 *     restore (surface + message projections), v4 format relationships, and store
 *     validateSessionLog with imageOffloadProjection; also compare digest of the
 *     final-surface signature before/after
 *   - archive only the removed/modified original events, per session, as
 *     <stamp>__seq<from>-<to>.jsonl.zst plus <stamp>.manifest.json (30 days);
 *     keep a short-lived exact .bak + manifest for rollback (7 days separately)
 *   - replace atomically only after the source log has been quiet and stable
 *
 * Live-session safety: the snapshot must be stable across the read. Events
 * the host appends after the snapshot are carried over losslessly: complete
 * zstd frames appended to the source are captured, validated (all three layers),
 * and placed after the replaced event frame. The replacement is renamed into
 * place only after the source has been quiet for SETTLE_MS and re-verified
 * immediately before the rename; anything that cannot be replaced safely is
 * skipped and retried on the next scan.
 *
 * Deletions happen ONLY inside the archive directory (expired archive/manifest
 * files) and the backup directory (expired exact .bak + its manifest, 7 days).
 * Nothing else is ever deleted by this tool.
 *
 * Manual use:
 *   node session-log-autotruncate.mjs                 # scan + truncate >30MiB + cleanup
 *   node session-log-autotruncate.mjs --dry-run       # report what would happen
 *   node session-log-autotruncate.mjs --target <file> # force one file (even <= threshold)
 *   node session-log-autotruncate.mjs --restore <manifest.json>  # rollback from .bak
 */
import { createHash } from 'node:crypto'
import { constants, createZstdCompress, createZstdDecompress, zstdCompress, zstdDecompressSync } from 'node:zlib'
import { promisify } from 'node:util'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { appendFile, mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const TOOL_VERSION = 2
const RULE_VERSION = '2026-12-20-surface-preserving-v2'
const zstdCompressAsync = promisify(zstdCompress)
const ZSTD_MAGIC = 4247762216
const CHECKSUM = { params: { [constants.ZSTD_c_checksumFlag]: 1 } }
const PLACEHOLDER_TYPE = 'superagent-truncation/removed'
const SESSION_LOG_NAME = 'session.v4.jsonl.zstd'
const SESSION_ARCHIVE_FILE_RE = /^(\d{8}-\d{6})__seq(\d+)-(\d+)\.jsonl\.zst$/
const SESSION_MANIFEST_FILE_RE = /^(\d{8}-\d{6})\.manifest\.json$/
const BACKUP_FILE_RE = /^(.+)__(\d{8})T(\d{2})(\d{2})(\d{2})(\d{3})Z\.session\.v4\.jsonl\.zstd\.bak$/
const BACKUP_MANIFEST_FILE_RE = /^(.+)__(\d{8})T(\d{2})(\d{2})(\d{2})(\d{3})Z\.manifest\.json$/
const LEGACY_ARCHIVE_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*__\d{8}T\d{9}Z\.(?:jsonl\.zstd|manifest\.json)$/

const SURFACE_TYPES = new Set(['system/message', 'user/message', 'developer/message', 'assistant/message', 'tool/result'])
const STUB_TEXT = '[truncated]'

const HOME = homedir()
const SESSIONS_ROOT = process.env.SESSION_TRUNCATE_ROOT || join(HOME, '.dsh', 'sessions')
const ARCHIVE_DIR = process.env.SESSION_TRUNCATE_ARCHIVE || join(HOME, '.dsh', 'state', 'superagent', 'session-archive')
const BACKUP_DIR = process.env.SESSION_TRUNCATE_BACKUP || join(HOME, '.dsh', 'state', 'superagent', 'backups', 'session-truncate')
const STATE_DIR = process.env.SESSION_TRUNCATE_STATE || join(HOME, '.dsh', 'state', 'superagent', 'session-log-maintenance')
const LOG_FILE = process.env.SESSION_TRUNCATE_LOG || join(STATE_DIR, 'autotruncate.log')
const STATUS_FILE = join(STATE_DIR, 'status.json')
const LOCK_FILE = join(STATE_DIR, 'autotruncate.lock')
const THRESHOLD_BYTES = Number(process.env.SESSION_TRUNCATE_THRESHOLD || 30 * 1024 * 1024)
const RETENTION_DAYS = Number(process.env.SESSION_TRUNCATE_RETENTION_DAYS || 30)
const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000
const BACKUP_RETENTION_DAYS = Number(process.env.SESSION_TRUNCATE_BACKUP_RETENTION_DAYS || 7)
const BACKUP_RETENTION_MS = BACKUP_RETENTION_DAYS * 24 * 60 * 60 * 1000
const SETTLE_MS = Number(process.env.SESSION_TRUNCATE_SETTLE_MS || 1200)
const COMMIT_WAIT_MS = Number(process.env.SESSION_TRUNCATE_COMMIT_WAIT_MS || 30000)
const READ_ATTEMPTS = Number(process.env.SESSION_TRUNCATE_READ_ATTEMPTS || 5)
const MAX_LOCK_AGE_MS = 2 * 60 * 60 * 1000
const VALIDATOR_CANDIDATES = [
  process.env.SESSION_TRUNCATE_VALIDATOR,
  join(HOME, '.dsh', 'state', 'superagent', 'tmp', 'rc2-extract', 'app-asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-session-store', 'lib', 'index.js'),
  join(HOME, '.dsh', 'state', 'superagent', 'tmp', 'superagent-0.3-audit', 'new-asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-session-store', 'lib', 'index.js'),
].filter(Boolean)
const FORMAT_VALIDATOR_ROOT = process.env.SESSION_TRUNCATE_FORMAT_VALIDATOR
  || join(HOME, '.dsh', 'state', 'superagent', 'scripts', 'session-log-validator', '0.2.2-rc.3')

const args = process.argv.slice(2)
const DRY_RUN = args.includes('--dry-run')
const FORCE = args.includes('--force')
const NO_CLEANUP = args.includes('--no-cleanup')
const targetIndex = args.indexOf('--target')
const TARGET_ONLY = targetIndex >= 0 ? args[targetIndex + 1] : undefined
const restoreIndex = args.indexOf('--restore')
const RESTORE_MANIFEST = restoreIndex >= 0 ? args[restoreIndex + 1] : undefined

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const isoNow = () => new Date().toISOString()
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')
// The watchdog is Windows PowerShell 5.1 and reads status.json as ANSI. Keep the
// status file pure ASCII by escaping non-ASCII code units; JSON parsers decode it back.
const asciiJson = (value) => JSON.stringify(value, null, 2)
  .replace(/[\u0080-\uFFFF]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'))
const compactStamp = (d = new Date()) => d.toISOString().replace(/[-:.]/g, '')
const localStamp = (d = new Date()) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`
const safeName = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_')

let logDirReady = false
async function log(level, msg, extra = {}) {
  const rec = { at: isoNow(), level, msg, ...extra }
  const line = JSON.stringify(rec)
  try {
    if (!logDirReady) { await mkdir(dirname(LOG_FILE), { recursive: true }); logDirReady = true }
    await appendFile(LOG_FILE, line + '\n', 'utf8')
  } catch { /* logging must never break maintenance */ }
  if (process.stdout.isTTY || DRY_RUN || RESTORE_MANIFEST) console.log(line)
}

// ---------------------------------------------------------------------------
// Zstandard frame scanning / record iteration
// ---------------------------------------------------------------------------
function scanOneFrame(buffer, start) {
  let offset = start
  if (buffer.length - offset < 4) throw new Error(`torn header at ${offset}`)
  if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) throw new Error(`bad zstd magic at ${offset}`)
  offset += 4
  if (offset === buffer.length) throw new Error('torn frame header')
  const descriptor = buffer.readUInt8(offset++)
  if ((descriptor & 24) !== 0) throw new Error('reserved frame-header bits')
  const contentSizeFlag = descriptor >>> 6
  const singleSegment = (descriptor & 32) !== 0
  const checksum = (descriptor & 4) !== 0
  const dictionaryFlag = descriptor & 3
  const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
  const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
  const headerBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
  if (buffer.length - offset < headerBytes) throw new Error('torn frame header body')
  offset += headerBytes
  for (;;) {
    if (buffer.length - offset < 3) throw new Error('torn block header')
    const header = buffer.readUIntLE(offset, 3)
    offset += 3
    const last = (header & 1) !== 0
    const type = (header >>> 1) & 3
    const size = header >>> 3
    if (type === 3) throw new Error('reserved block type')
    offset += type === 1 ? 1 : size
    if (offset > buffer.length) throw new Error('torn block body')
    if (last) break
  }
  if (checksum) {
    if (buffer.length - offset < 4) throw new Error('torn checksum')
    offset += 4
  }
  return offset
}

function scanFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const end = scanOneFrame(buffer, offset)
    frames.push({ start: offset, end })
    offset = end
  }
  return frames
}

/** Scan the complete frames of a chunk; an incomplete trailing frame is left unconsumed. */
function scanCompleteFrames(buffer) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    try {
      const end = scanOneFrame(buffer, offset)
      frames.push({ start: offset, end })
      offset = end
    } catch {
      break
    }
  }
  return { frames, consumed: offset }
}

function forEachRecord(buffer, visit, frames = scanFrames(buffer)) {
  let headerText
  let eventCount = 0
  for (let frameIndex = 0; frameIndex < frames.length; frameIndex++) {
    const frame = frames[frameIndex]
    const text = zstdDecompressSync(buffer.subarray(frame.start, frame.end)).toString('utf8')
    for (const line of text.split('\n')) {
      if (line === '') continue
      const event = JSON.parse(line)
      if (event.type === 'session') {
        if (headerText !== undefined) throw new Error('duplicate session header')
        headerText = line
        continue
      }
      visit(event, eventCount, frameIndex)
      eventCount++
    }
  }
  if (headerText === undefined) throw new Error('session header not found')
  return { headerText, eventCount, frameCount: frames.length }
}

function decodeLog(buffer, frames) {
  let header
  let headerText
  const events = []
  for (const frame of frames) {
    const text = zstdDecompressSync(buffer.subarray(frame.start, frame.end)).toString('utf8')
    for (const line of text.split('\n')) {
      if (line === '') continue
      const row = JSON.parse(line)
      if (row.type === 'session') {
        if (headerText !== undefined) throw new Error('duplicate session header')
        header = row
        headerText = line
      } else {
        events.push(row)
      }
    }
  }
  if (headerText === undefined || header === undefined) throw new Error('session header not found')
  return { header, headerText, events }
}

function analyzeBuffer(buffer, frames) {
  const { header, headerText, events } = decodeLog(buffer, frames)
  let lastSeq = -1
  let maxSeq = -1
  let gaps = 0
  let lastTurnStart = -1
  let requestHeaderSeq = -1
  let lastSessionTitle = null
  let checkpointSeq = -1
  const compactionTypes = { start: 0, summary: 0, end: 0, prune: 0 }
  const eventDigest = createHash('sha256')
  for (const event of events) {
    if (typeof event.seq !== 'number') throw new Error(`event without seq: ${event.type}`)
    if (event.seq !== lastSeq + 1) gaps++
    lastSeq = event.seq
    maxSeq = Math.max(maxSeq, event.seq)
    eventDigest.update(JSON.stringify(event))
    eventDigest.update('\n')
    if (event.type === 'turn/start') lastTurnStart = event.seq
    if (event.type === 'request/header') requestHeaderSeq = event.seq
    if (event.type === 'user/message' && event.data?.source?.kind === 'compact-checkpoint') checkpointSeq = event.seq
    if (event.type === 'session/title' && typeof event.data?.title === 'string') lastSessionTitle = event.data.title
    if (event.type === 'compaction/start') compactionTypes.start++
    else if (event.type === 'compaction/summary') compactionTypes.summary++
    else if (event.type === 'compaction/end') compactionTypes.end++
    else if (event.type === 'compaction/prune') compactionTypes.prune++
  }
  if (events.length !== maxSeq + 1 || gaps !== 0) {
    throw new Error(`non-contiguous original log: count=${events.length} maxSeq=${maxSeq} gaps=${gaps}`)
  }
  const plan = {
    header,
    headerText,
    eventCount: events.length,
    maxSeq,
    frameCount: frames.length,
    lastTurnStart,
    checkpointSeq,
    requestHeaderSeq,
    lastSessionTitle,
    eventsSha256: eventDigest.digest('hex'),
    compactionTypes,
  }
  // Keep the decoded event list available to the shrink step without serializing it into status.json.
  Object.defineProperty(plan, 'events', { value: events, enumerable: false })
  return plan
}

function placeholderFor(event) {
  return {
    type: PLACEHOLDER_TYPE,
    seq: event.seq,
    time: event.time,
    data: { removed: event.type },
    ignorable: true,
  }
}

function stubText() {
  return [{ type: 'text', text: STUB_TEXT }]
}

// Current model-visible surface after all append/replace operations (same logic as DSH foldSurface).
function replaySurface(events) {
  const nodes = []
  const shadowed = new Map()
  for (const event of events) {
    if (!SURFACE_TYPES.has(event.type)) continue
    const op = event.surfaceOp
    if (op === 'append') { nodes.push(event.seq); continue }
    if (op && typeof op === 'object' && op.op === 'replace') {
      const a = nodes.indexOf(op.startSeq)
      const b = nodes.indexOf(op.endSeq)
      if (a < 0 || b < a) throw new Error(`bad replace at seq ${event.seq}: ${op.startSeq}..${op.endSeq}`)
      shadowed.set(event.seq, nodes.slice(a, b - a + 1))
      nodes.splice(a, b - a + 1, event.seq)
      continue
    }
    throw new Error(`unknown surface marker at seq ${event.seq} (${event.type})`)
  }
  return { nodes, shadowed }
}

// Reuse the verified surface-preserving implementation:
// structural/relationship/state events stay intact; only message bodies that are NOT on the
// final surface are stubbed, so compaction summaries and the current context stay byte-identical.
function shrinkPreservingSurface(events) {
  const surface = replaySurface(events)
  const finalNodes = new Set(surface.nodes)
  const out = new Array(events.length)
  const counts = {
    keptSurface: finalNodes.size,
    stubbedMessages: 0,
    stubbedToolCalls: 0,
    droppedOffloads: 0,
    keptOffloads: 0,
    placeholders: 0,
    unchanged: 0,
  }

  // Which tool-call ids are advertised by assistant messages that remain on the final surface?
  const advertisedFinal = new Map()
  for (const event of events) {
    if (event.type !== 'assistant/message') continue
    const content = event.data?.message?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (block?.type === 'tool-call' && typeof block.id === 'string') {
        advertisedFinal.set(block.id, { final: finalNodes.has(event.seq), args: block.arguments })
      }
    }
  }

  for (let i = 0; i < events.length; i++) {
    const event = events[i]
    if (event.type === 'assistant/message') {
      // The embedded provider stream is huge and is never replayed from the log; the
      // settlement shape only requires it to be an array, so keep an empty one.
      const data = { ...event.data, stream: [] }
      const message = { ...event.data.message }
      if (!finalNodes.has(event.seq)) {
        const blocks = (Array.isArray(message.content) ? message.content : [])
          .filter((block) => block?.type === 'tool-call')
          .map((block) => ({ ...block, arguments: '{}' }))
        message.content = blocks
        counts.stubbedMessages++
      } else {
        counts.unchanged++
      }
      out[i] = { ...event, data: { ...data, message } }
      continue
    }
    if (event.type === 'assistant/attempt') {
      out[i] = { ...event, data: { ...event.data, stream: [] } }
      continue
    }
    if (finalNodes.has(event.seq)) { out[i] = event; counts.unchanged++; continue }
    if (event.type === 'image/offload') {
      const targets = (event.data?.targets ?? []).filter((target) => finalNodes.has(target.seq))
      if (targets.length === 0) { out[i] = placeholderFor(event); counts.droppedOffloads++; counts.placeholders++; continue }
      out[i] = targets.length === (event.data?.targets?.length ?? 0) ? event : { ...event, data: { ...event.data, targets } }
      counts.keptOffloads++
      continue
    }
    if (event.type === 'user/message') {
      out[i] = { ...event, data: { ...event.data, content: stubText() } }
      counts.stubbedMessages++
      continue
    }
    if (event.type === 'developer/message') {
      const content = Array.isArray(event.data?.message?.content) ? event.data.message.content : []
      const keptBlocks = content.filter((block) => block?.type === 'tool-addition' || block?.type === 'tool-removal')
      out[i] = {
        ...event,
        data: {
          ...event.data,
          message: { ...event.data.message, content: keptBlocks.length > 0 ? keptBlocks : stubText() },
        },
      }
      counts.stubbedMessages++
      continue
    }
    if (event.type === 'tool/result') {
      out[i] = { ...event, data: { ...event.data, message: { ...event.data.message, content: stubText() } } }
      counts.stubbedMessages++
      continue
    }
    if (event.type === 'tool/call') {
      const info = event.data?.callId === undefined ? undefined : advertisedFinal.get(event.data.callId)
      if (info && !info.final) {
        out[i] = { ...event, data: { ...event.data, arguments: '{}' } }
        counts.stubbedToolCalls++
        continue
      }
      out[i] = event
      continue
    }
    // Keep system messages, compaction lifecycle/summary/prune, request headers/context,
    // retries, commands, skeleton, plugin state records, etc. untouched.
    out[i] = event
  }
  return { events: out, finalNodes: surface.nodes, counts }
}

function surfaceMessageSignature(events) {
  const { nodes } = replaySurface(events)
  return nodes.map((seq) => {
    const event = events[seq]
    let data = event.data
    if (event.type === 'assistant/message' && data && typeof data === 'object') {
      const { stream, ...rest } = data
      data = rest
    }
    return JSON.stringify({ seq: event.seq, type: event.type, data, surfaceOp: event.surfaceOp, sourceEventSeqs: event.sourceEventSeqs })
  })
}

function surfaceSignatureSha256OfLines(lines) {
  const digest = createHash('sha256')
  for (const line of lines) {
    digest.update(line)
    digest.update('\n')
  }
  return digest.digest('hex')
}

function buildTruncatedEvents(buffer, frames, plan) {
  const originalEvents = plan.events
  if (!Array.isArray(originalEvents)) throw new Error('original event list unavailable')
  if (originalEvents.length !== plan.eventCount) throw new Error(`original event count mismatch: ${originalEvents.length} vs ${plan.eventCount}`)
  const beforeSig = surfaceMessageSignature(originalEvents)
  const shrunk = shrinkPreservingSurface(originalEvents)
  const afterSig = surfaceMessageSignature(shrunk.events)
  if (beforeSig.length !== afterSig.length) {
    throw new Error(`surface node count changed: ${beforeSig.length} -> ${afterSig.length}`)
  }
  for (let i = 0; i < beforeSig.length; i++) {
    if (beforeSig[i] !== afterSig[i]) throw new Error(`surface node ${i} changed (seq ${shrunk.finalNodes[i]})`)
  }
  const removedSeqs = []
  for (let i = 0; i < originalEvents.length; i++) {
    if (originalEvents[i] !== shrunk.events[i]) removedSeqs.push(i)
  }
  if (shrunk.events.length !== plan.eventCount) throw new Error(`event count changed: ${shrunk.events.length} vs ${plan.eventCount}`)
  for (let i = 0; i < shrunk.events.length; i++) {
    if (shrunk.events[i].seq !== i) throw new Error(`new seq mismatch at ${i}: ${shrunk.events[i].seq}`)
  }
  const sigDigest = surfaceSignatureSha256OfLines(beforeSig)
  return {
    newEvents: shrunk.events,
    removedSeqs,
    finalNodes: shrunk.finalNodes,
    surfaceMessages: shrunk.finalNodes.length,
    surfaceSignatureSha256: sigDigest,
    counts: shrunk.counts,
  }
}

let validatorPromise
function resolveValidator() {
  if (!validatorPromise) {
    validatorPromise = (async () => {
      for (const candidate of VALIDATOR_CANDIDATES) {
        if (!existsSync(candidate)) continue
        const mod = await import(pathToFileURL(candidate).href)
        const fn = mod.validateSessionLog ?? mod.default?.validateSessionLog
        if (typeof fn === 'function') return { path: candidate, validateSessionLog: fn }
      }
      throw new Error(`validateSessionLog module not found; candidates: ${VALIDATOR_CANDIDATES.join(' | ')}`)
    })()
  }
  return validatorPromise
}

let formatValidatorPromise
function resolveFormatValidator() {
  if (!formatValidatorPromise) {
    formatValidatorPromise = (async () => {
      const base = join(FORMAT_VALIDATOR_ROOT, 'node_modules', '@deepseek-ai')
      const sessionPath = join(base, 'dsh-session', 'lib', 'index.js')
      const formatPath = join(base, 'dsh-session-format-v3-to-v4', 'lib', 'index.js')
      const catalogPath = join(base, 'dsh-session-format-catalog', 'lib', 'index.js')
      const imageOffloadPath = join(base, 'dsh-compaction-image-offload', 'lib', 'types', 'projection.js')
      for (const p of [sessionPath, formatPath, catalogPath, imageOffloadPath]) {
        if (!existsSync(p)) throw new Error(`DSH validation module unavailable: ${p}`)
      }
      const session = await import(pathToFileURL(sessionPath).href)
      const format = await import(pathToFileURL(formatPath).href)
      const catalog = await import(pathToFileURL(catalogPath).href)
      const imageOffload = await import(pathToFileURL(imageOffloadPath).href)
      if (typeof format.restoreReleasedV4Artifact !== 'function'
        || typeof session.KNOWN_SESSION_EVENT_TYPES?.has !== 'function'
        || typeof catalog.sessionFormatCatalog?.createRestore !== 'function'
        || typeof imageOffload.imageOffloadProjection?.project !== 'function') {
        throw new Error('DSH validation package exports are incomplete (need format, catalog, imageOffload projection)')
      }
      const fullValidate = async (header, events) => {
        // 1) catalog restore: strict/current surface + relationships + message projections.
        const restore = catalog.sessionFormatCatalog.createRestore(header, { recovery: 'strict', validation: 'current' })
        for (const event of events) restore.decodeRow(event)
        restore.finish()
        // 2) installed format-layer relationship validator.
        const { type: _type, ...logicalHeader } = header
        format.restoreReleasedV4Artifact({ header: logicalHeader, events, inheritedEventCount: 0 }, session.KNOWN_SESSION_EVENT_TYPES)
        // 3) store validator with the image-offload message projection.
        const store = await resolveValidator()
        store.validateSessionLog(header, events, 0, 'snapshot', [imageOffload.imageOffloadProjection])
      }
      return {
        path: FORMAT_VALIDATOR_ROOT,
        validate: (headerText, events) => fullValidate(JSON.parse(headerText), events),
        fullValidate,
      }
    })()
  }
  return formatValidatorPromise
}

async function buildReplacement(headerText, newEvents) {
  const headerLine = headerText + '\n'
  const eventText = newEvents.map((event) => JSON.stringify(event)).join('\n') + '\n'
  const headerFrame = await zstdCompressAsync(Buffer.from(headerLine, 'utf8'), CHECKSUM)
  const eventFrame = await zstdCompressAsync(Buffer.from(eventText, 'utf8'), CHECKSUM)
  const replacement = Buffer.concat([headerFrame, eventFrame])
  const newFrames = scanFrames(replacement)
  if (newFrames.length !== 2 || newFrames[0].start !== 0 || newFrames[1].start !== newFrames[0].end) {
    throw new Error('new log frame layout invalid')
  }
  const checkHeader = zstdDecompressSync(replacement.subarray(newFrames[0].start, newFrames[0].end)).toString('utf8')
  const checkBody = zstdDecompressSync(replacement.subarray(newFrames[1].start, newFrames[1].end)).toString('utf8')
  const checkCount = checkBody.split('\n').filter((line) => line !== '').length
  if (checkHeader !== headerLine || checkCount !== newEvents.length) throw new Error('new log self-check failed')
  return { replacement, frames: newFrames.length, lines: checkCount, newHash: sha256(replacement) }
}

async function writeDurable(path, data, flag = 'wx') {
  const handle = await open(path, flag, 0o600)
  try {
    await handle.writeFile(data)
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function verifyCopy(path, expectedBytes, expectedHash) {
  const st = await stat(path)
  if (st.size !== expectedBytes) throw new Error(`copy size mismatch for ${path}: ${st.size} vs ${expectedBytes}`)
  const data = await readFile(path)
  if (data.length !== expectedBytes) throw new Error(`copy read size mismatch for ${path}`)
  const actual = sha256(data)
  if (actual !== expectedHash) throw new Error(`copy hash mismatch for ${path}: ${actual} vs ${expectedHash}`)
  // Confirm the copy is structurally readable as concatenated zstd frames.
  const frames = scanFrames(data)
  if (frames.length === 0 || frames.at(-1).end !== data.length) throw new Error(`copy is not readable zstd frames: ${path}`)
  // Decompress the first (header) frame and the last frame as a readability probe.
  zstdDecompressSync(data.subarray(frames[0].start, frames[0].end))
  zstdDecompressSync(data.subarray(frames.at(-1).start, frames.at(-1).end))
  return { bytes: st.size, sha256: actual, frames: frames.length }
}

async function rollbackExact(target, backupPath, expectedBytes, expectedHash) {
  const backup = await readFile(backupPath)
  if (backup.length !== expectedBytes || sha256(backup) !== expectedHash) {
    throw new Error(`rollback backup verification failed: ${backupPath}`)
  }
  const tmp = `${target}.rollback-${compactStamp()}.tmp`
  await writeDurable(tmp, backup)
  const pre = await stat(target).catch(() => null)
  await rename(tmp, target)
  const restored = await readFile(target)
  if (restored.length !== expectedBytes || sha256(restored) !== expectedHash) {
    throw new Error(`rollback read-back verification failed for ${target}`)
  }
  return { bytes: restored.length, preRollbackBytes: pre?.size ?? null }
}

async function writeRemovedArchive(archivePath, removedSeqs, buffer, frames) {
  if (removedSeqs.length === 0) throw new Error('no removed events to archive')
  for (let i = 1; i < removedSeqs.length; i++) {
    if (removedSeqs[i] <= removedSeqs[i - 1]) throw new Error('removed seq list is not strictly ascending')
  }
  const removed = new Set(removedSeqs)
  const tmp = `${archivePath}.tmp-${process.pid}`
  try {
    await mkdir(dirname(archivePath), { recursive: true })
    const writeDigest = createHash('sha256')
    let writeCount = 0
    async function* lines() {
      for (const frame of frames) {
        const text = zstdDecompressSync(buffer.subarray(frame.start, frame.end)).toString('utf8')
        for (const line of text.split('\n')) {
          if (line === '') continue
          const event = JSON.parse(line)
          if (event.type === 'session' || !removed.has(event.seq)) continue
          const canonical = JSON.stringify(event) + '\n'
          writeDigest.update(canonical)
          writeCount++
          yield Buffer.from(canonical, 'utf8')
        }
      }
    }
    await pipeline(Readable.from(lines(), { objectMode: false }), createZstdCompress(CHECKSUM), createWriteStream(tmp, { flags: 'wx', mode: 0o600 }))
    if (writeCount !== removedSeqs.length) throw new Error(`removed archive count mismatch: wrote ${writeCount} of ${removedSeqs.length}`)
    // Verify the archive is a readable zstd frame and contains exactly the recorded old events.
    const readDigest = createHash('sha256')
    let readCount = 0
    const reader = createInterface({ input: createReadStream(tmp).pipe(createZstdDecompress()), crlfDelay: Infinity })
    for await (const line of reader) {
      if (line === '') continue
      const event = JSON.parse(line)
      if (event.seq !== removedSeqs[readCount]) {
        throw new Error(`removed archive seq mismatch at ${readCount}: ${event.seq} vs ${removedSeqs[readCount]}`)
      }
      readDigest.update(line + '\n')
      readCount++
    }
    if (readCount !== removedSeqs.length) throw new Error(`removed archive read-back count mismatch: ${readCount} vs ${removedSeqs.length}`)
    if (readDigest.digest('hex') !== writeDigest.digest('hex')) throw new Error('removed archive event content hash mismatch')
    const handle = await open(tmp, 'r+')
    try { await handle.sync() } finally { await handle.close() }
    const bytes = (await stat(tmp)).size
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(tmp)) digest.update(chunk)
    const sha = digest.digest('hex')
    await rename(tmp, archivePath)
    return { bytes, sha256: sha, eventCount: readCount }
  } catch (error) {
    await unlink(tmp).catch(() => {})
    throw error
  }
}

async function readStableSnapshot(target) {
  let lastError = null
  let lastInfo = null
  for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
    try {
      const pre = await stat(target)
      const buffer = await readFile(target)
      const post = await stat(target)
      if (pre.size !== buffer.length || post.size !== buffer.length
        || pre.mtimeMs !== post.mtimeMs || post.mtimeMs !== pre.mtimeMs) {
        lastError = 'changed-while-reading'
        lastInfo = { snapshotBytes: buffer.length, currentBytes: post.size }
        await sleep(200)
        continue
      }
      let frames
      try {
        frames = scanFrames(buffer)
        if (frames.length === 0) throw new Error('no zstd frames')
        if (frames.at(-1).end !== buffer.length) throw new Error('torn tail frame')
      } catch (error) {
        lastError = `invalid-zstd-frames: ${error?.message ?? error}`
        await sleep(200)
        continue
      }
      return { ok: true, buffer, frames, stat: post }
    } catch (error) {
      lastError = `read-failed: ${error?.message ?? error}`
      await sleep(200)
    }
  }
  return { ok: false, error: lastError, info: lastInfo }
}

async function truncateOne(target, options = {}) {
  const opts = { dryRun: DRY_RUN, force: FORCE, ...options }
  const result = { target, status: 'skipped', reason: null, at: isoNow() }
  let before
  try { before = await stat(target) } catch (error) {
    result.reason = 'stat-failed'
    result.error = String(error?.message ?? error)
    return result
  }
  result.originalBytes = before.size
  if (!opts.force && before.size <= THRESHOLD_BYTES) {
    result.reason = 'below-threshold'
    return result
  }

  const snap = await readStableSnapshot(target)
  if (!snap.ok) {
    result.reason = 'changed-while-reading'
    result.error = snap.error
    Object.assign(result, snap.info ?? {})
    return result
  }
  const { buffer, frames, stat: stableStat } = snap
  const originalHash = sha256(buffer)
  result.originalBytes = buffer.length
  result.originalHash = originalHash

  let plan
  try {
    plan = analyzeBuffer(buffer, frames)
  } catch (error) {
    result.reason = 'analyze-failed'
    result.error = String(error?.message ?? error)
    return result
  }
  result.plan = plan
  if (plan.eventCount === 0) { result.reason = 'empty-log'; return result }

  let built
  try {
    built = buildTruncatedEvents(buffer, frames, plan)
  } catch (error) {
    result.reason = 'build-failed'
    result.error = String(error?.message ?? error)
    return result
  }
  result.counts = built.counts
  result.surfaceNodes = built.surfaceMessages
  result.surfaceSignatureSha256 = built.surfaceSignatureSha256
  if (built.removedSeqs.length === 0) { result.reason = 'nothing-to-remove'; return result }

  let validator
  let formatValidator
  try {
    validator = await resolveValidator()
    formatValidator = await resolveFormatValidator()
  } catch (error) {
    result.reason = 'validator-unavailable'
    result.error = String(error?.message ?? error)
    return result
  }
  try {
    // Three layers: catalog surface/projection restore + v4 format relationships + store validation.
    await formatValidator.fullValidate(plan.header, built.newEvents)
    result.validatorPath = validator.path
    result.formatValidatorPath = formatValidator.path
  } catch (error) {
    result.reason = 'format-validation-failed'
    result.error = String(error?.stack ?? error)
    return result
  }

  let compressed
  try {
    compressed = await buildReplacement(plan.headerText, built.newEvents)
  } catch (error) {
    result.reason = 'compress-failed'
    result.error = String(error?.message ?? error)
    return result
  }
  const replacement = compressed.replacement
  result.replacementBytes = replacement.length
  result.replacementHash = compressed.newHash
  if (replacement.length >= buffer.length) {
    result.reason = 'no-size-reduction'
    return result
  }

  await log('info', 'truncation-plan', {
    target, originalBytes: buffer.length, replacementBytes: replacement.length,
    surfaceNodes: built.surfaceMessages, surfaceSignatureSha256: built.surfaceSignatureSha256,
    removedEvents: built.removedSeqs.length, checkpointSeq: plan.checkpointSeq,
    compactionEvents: plan.compactionTypes, counts: built.counts, dryRun: opts.dryRun,
  })

  if (opts.dryRun) {
    result.status = 'dry-run'
    return result
  }

  const header = JSON.parse(plan.headerText)
  const sessionId = safeName(header.id ?? basename(dirname(target)))
  const stamp = localStamp()
  const backupStamp = compactStamp()
  const removedSeqs = built.removedSeqs
  const removedFrom = removedSeqs[0]
  const removedTo = removedSeqs.at(-1)
  const sessionArchiveDir = join(ARCHIVE_DIR, sessionId)
  const archiveName = `${stamp}__seq${removedFrom}-${removedTo}.jsonl.zst`
  const manifestName = `${stamp}.manifest.json`
  const backupName = `${sessionId}__${backupStamp}.session.v4.jsonl.zstd.bak`
  const backupManifestName = `${sessionId}__${backupStamp}.manifest.json`
  const archivePath = join(sessionArchiveDir, archiveName)
  const manifestPath = join(sessionArchiveDir, manifestName)
  const backupPath = join(BACKUP_DIR, backupName)
  const backupManifestPath = join(BACKUP_DIR, backupManifestName)
  const tmp = `${target}.truncate-${backupStamp}.tmp`

  const manifest = {
    format: 'dsh-session-archive/v2',
    toolVersion: TOOL_VERSION,
    ruleVersion: RULE_VERSION,
    createdAt: isoNow(),
    status: 'archived',
    replaced: false,
    sessionId,
    sessionName: plan.lastSessionTitle ?? header.id ?? sessionId,
    sessionTitle: plan.lastSessionTitle ?? null,
    sourcePath: target,
    reason: `auto-truncate: size ${buffer.length} > threshold ${THRESHOLD_BYTES}; surface-preserving body stubbing (current-context nodes unchanged)`,
    originalBytes: buffer.length,
    originalSha256: originalHash,
    originalMtimeMs: stableStat.mtimeMs,
    replacementBytes: replacement.length,
    afterBytes: replacement.length,
    replacementSha256: compressed.newHash,
    archivePath,
    archiveFile: archiveName,
    archiveBytes: null,
    archiveSha256: null,
    archiveEventCount: removedSeqs.length,
    removedSeqFrom: removedFrom,
    removedSeqTo: removedTo,
    removedSeqRange: { from: removedFrom, to: removedTo },
    removedEventCount: removedSeqs.length,
    backupPath,
    backupFile: backupName,
    backupManifestPath,
    archiveManifestPath: manifestPath,
    restore: 'Run: node session-log-autotruncate.mjs --restore <manifestPath>. backupPath holds the exact pre-truncation snapshot; archivePath holds only the removed/modified original events (zstd JSONL, seq order). Events appended after the snapshot are not in either file.',
    validation: {
      validator: validator.path,
      formatValidator: formatValidator.path,
      passed: true,
      events: plan.eventCount,
      snapshotValidation: true,
      formatValidation: true,
      catalogRestoreValidation: true,
      messageProjectionValidation: true,
      surfaceSignatureMatch: true,
      surfaceNodes: built.surfaceMessages,
      surfaceSignatureSha256: built.surfaceSignatureSha256,
      combinedValidation: false,
      combinedFormatValidation: false,
    },
    surface: {
      eventCount: plan.eventCount,
      maxSeq: plan.maxSeq,
      lastTurnStart: plan.lastTurnStart,
      checkpointSeq: plan.checkpointSeq,
      requestHeaderSeq: plan.requestHeaderSeq,
      frameCount: plan.frameCount,
      compactionEvents: plan.compactionTypes,
      nodes: built.surfaceMessages,
      signatureSha256: built.surfaceSignatureSha256,
      expectedSignatureSha256: built.surfaceSignatureSha256,
      counts: built.counts,
    },
    archivesRemovedEvents: true,
    deltaCarriedBytes: 0,
    deltaCarriedFrames: 0,
    deltaCarriedEvents: 0,
    verification: null,
    postReplace: null,
  }
  manifest.eventsSha256 = plan.eventsSha256

  const persistManifests = async () => {
    const json = JSON.stringify(manifest, null, 2)
    await writeFile(manifestPath, json)
    await writeFile(backupManifestPath, json)
  }

  const failPostReplace = async (reason, error) => {
    let rollbackError = null
    let rollbackInfo = null
    try {
      rollbackInfo = await rollbackExact(target, backupPath, buffer.length, originalHash)
    } catch (caught) {
      rollbackError = caught
    }
    const rolledBack = rollbackError === null
    result.reason = rolledBack ? `${reason}-rolled-back` : `${reason}-rollback-failed`
    result.error = String(error?.stack ?? error)
      + (rollbackError ? `; rollback failed: ${String(rollbackError?.message ?? rollbackError)}` : '')
    result.rolledBack = rolledBack
    result.archivePath = archivePath
    result.backupPath = backupPath
    result.manifestPath = manifestPath
    manifest.status = rolledBack ? 'rolled-back' : 'failed'
    manifest.replaced = false
    manifest.postReplace = {
      verifiedAt: isoNow(),
      ok: false,
      error: String(error?.message ?? error),
      expectedPrefixBytes: finalExpectedLength,
      expectedPrefixSha256: finalHash.copy().digest('hex'),
      expectedSurfaceSignatureSha256,
      rolledBack,
      rollbackError: rollbackError ? String(rollbackError?.message ?? rollbackError) : null,
      rollbackBytes: rollbackInfo?.bytes ?? null,
      preRollbackBytes: rollbackInfo?.preRollbackBytes ?? null,
    }
    await persistManifests().catch(() => {})
    await log('error', 'post-replace-failed', { target, reason: result.reason, rolledBack, error: result.error })
    return result
  }

  let tmpHandle = null
  let archiveWritten = false
  let manifestWritten = false
  let renamed = false
  let abortReason = null
  try {
    // 1) Write the replacement to a temp file beside the target.
    tmpHandle = await open(tmp, 'wx', 0o600)
    await tmpHandle.writeFile(replacement)
    await tmpHandle.sync()

    // 2) Archive the removed/modified original events (zstd JSONL, seq order) and
    //    keep a short-lived exact .bak for rollback; verify both are readable
    //    BEFORE anything touches the session log. No placeholders are archived.
    await mkdir(sessionArchiveDir, { recursive: true })
    await mkdir(BACKUP_DIR, { recursive: true })
    const archiveCheck = await writeRemovedArchive(archivePath, removedSeqs, buffer, frames)
    manifest.archiveBytes = archiveCheck.bytes
    manifest.archiveSha256 = archiveCheck.sha256
    manifest.archiveEventCount = archiveCheck.eventCount
    await writeDurable(backupPath, buffer)
    const backupCheck = await verifyCopy(backupPath, buffer.length, originalHash)
    manifest.verification = {
      archiveReadable: true,
      archiveFormat: 'zstd-jsonl-events',
      archiveEventCount: archiveCheck.eventCount,
      archiveBytes: archiveCheck.bytes,
      archiveSha256: archiveCheck.sha256,
      archiveSha256Match: true,
      backupReadable: true,
      backupFrames: backupCheck.frames,
      backupSha256Match: true,
    }
    archiveWritten = true
    await persistManifests()
    manifestWritten = true
  } catch (error) {
    if (tmpHandle) { await tmpHandle.close().catch(() => {}); tmpHandle = null }
    await unlink(tmp).catch(() => {})
    result.reason = 'archive-verify-failed'
    result.error = String(error?.stack ?? error)
    return result
  }

  let capturedEnd = buffer.length
  let lastCapturedSeq = plan.maxSeq
  let expectedSurfaceSignatureSha256 = built.surfaceSignatureSha256
  const deltaEvents = []
  let deltaBytes = 0
  let deltaFrames = 0
  const finalHash = createHash('sha256').update(replacement)
  let finalExpectedLength = replacement.length
  const commitDeadline = Date.now() + COMMIT_WAIT_MS
  let lastDeltaProgress = Date.now()

  try {
    for (;;) {
      let cur
      try {
        cur = await stat(target)
      } catch (error) {
        abortReason = 'source-missing'
        result.error = String(error?.message ?? error)
        break
      }
      if (cur.size < capturedEnd) { abortReason = 'source-shrunk'; break }

      if (cur.size > capturedEnd) {
        const length = cur.size - capturedEnd
        const fh = await open(target, 'r')
        let chunk
        try {
          chunk = Buffer.allocUnsafe(length)
          let read = 0
          while (read < length) {
            const { bytesRead } = await fh.read(chunk, read, length - read, capturedEnd + read)
            if (!bytesRead) break
            read += bytesRead
          }
          if (read !== length) chunk = chunk.subarray(0, read)
        } finally {
          await fh.close()
        }
        const parsed = scanCompleteFrames(chunk)
        if (parsed.frames.length > 0) {
          const frameBufs = []
          const newEvents = []
          let nextSeq = lastCapturedSeq + 1
          for (const fr of parsed.frames) {
            const raw = chunk.subarray(fr.start, fr.end)
            const text = zstdDecompressSync(raw).toString('utf8')
            for (const line of text.split('\n')) {
              if (line === '') continue
              const ev = JSON.parse(line)
              if (ev.type === 'session') throw new Error('unexpected session header in appended frame')
              if (typeof ev.seq !== 'number' || ev.seq !== nextSeq) {
                throw new Error(`appended-event seq discontinuity: expected ${nextSeq}, got ${ev.seq}`)
              }
              nextSeq++
              newEvents.push(ev)
            }
            frameBufs.push(raw)
          }
          const deltaBuf = Buffer.concat(frameBufs)
          await tmpHandle.write(deltaBuf)
          await tmpHandle.sync()
          finalHash.update(deltaBuf)
          deltaBytes += deltaBuf.length
          deltaFrames += parsed.frames.length
          deltaEvents.push(...newEvents)
          capturedEnd += parsed.consumed
          finalExpectedLength += deltaBuf.length
          lastCapturedSeq = nextSeq - 1
          lastDeltaProgress = Date.now()
          continue
        }
        if (Date.now() - lastDeltaProgress > 10000) { abortReason = 'delta-parse-stalled'; break }
        if (Date.now() > commitDeadline) { abortReason = 'still-active'; break }
        await sleep(150)
        continue
      }

      const quietFor = Date.now() - cur.mtimeMs
      if (quietFor < SETTLE_MS) {
        if (Date.now() > commitDeadline) { abortReason = 'still-active'; break }
        await sleep(Math.min(300, Math.max(50, SETTLE_MS - quietFor)))
        continue
      }

      // Quiet and unchanged for SETTLE_MS. Validate the combined event stream
      // (truncated snapshot events + carried appended events) before swapping.
      if (deltaEvents.length > 0) {
        try {
          const combinedNew = built.newEvents.concat(deltaEvents)
          await formatValidator.fullValidate(plan.header, combinedNew)
          const originalCombinedSignature = surfaceMessageSignature(plan.events.concat(deltaEvents))
          const newCombinedSignature = surfaceMessageSignature(combinedNew)
          if (originalCombinedSignature.length !== newCombinedSignature.length
            || originalCombinedSignature.some((line, index) => line !== newCombinedSignature[index])) {
            throw new Error('combined surface signature changed after carrying active append delta')
          }
          expectedSurfaceSignatureSha256 = surfaceSignatureSha256OfLines(newCombinedSignature)
          manifest.surface.expectedSignatureSha256 = expectedSurfaceSignatureSha256
          manifest.validation.combinedValidation = true
          manifest.validation.combinedFormatValidation = true
          manifest.validation.combinedCatalogRestoreValidation = true
          manifest.validation.combinedMessageProjectionValidation = true
          manifest.validation.combinedSurfaceSignatureMatch = true
          manifest.validation.combinedEvents = combinedNew.length
        } catch (error) {
          abortReason = 'delta-validation-failed'
          result.error = String(error?.stack ?? error)
          break
        }
      }
      const afterValidate = await stat(target)
      if (afterValidate.size !== capturedEnd || afterValidate.mtimeMs !== cur.mtimeMs) continue
      if (Date.now() - afterValidate.mtimeMs < SETTLE_MS) continue

      manifest.replacementBytes = finalExpectedLength
      manifest.afterBytes = finalExpectedLength
      manifest.replacementSha256 = finalHash.copy().digest('hex')
      manifest.deltaCarriedBytes = deltaBytes
      manifest.deltaCarriedFrames = deltaFrames
      manifest.deltaCarriedEvents = deltaEvents.length
      manifest.maxSeqAtVerify = lastCapturedSeq
      manifest.status = 'ready-to-replace'
      await persistManifests()

      const immediatelyBefore = await stat(target)
      if (immediatelyBefore.size !== capturedEnd || immediatelyBefore.mtimeMs !== afterValidate.mtimeMs) continue
      try {
        await tmpHandle.close()
        tmpHandle = null
        await rename(tmp, target)
        renamed = true
        break
      } catch (error) {
        result.error = String(error?.stack ?? error)
        tmpHandle = await open(tmp, 'a')
        await sleep(100)
        if (Date.now() > commitDeadline) { abortReason = 'rename-failed'; break }
        continue
      }
    }

    if (!renamed) {
      result.reason = abortReason ?? 'not-replaced'
      result.archivePath = archivePath
      result.backupPath = backupPath
      result.manifestPath = manifestPath
      return result
    }

    let finalBuf
    try {
      finalBuf = await readFile(target)
    } catch (error) {
      return await failPostReplace('post-replace-read-failed', error)
    }
    const expectedHash = finalHash.copy().digest('hex')
    let postReplaceError = null
    let postReplaceInfo = null
    try {
      if (finalBuf.length < finalExpectedLength) {
        throw new Error(`post-replace prefix shorter than expected: ${finalBuf.length} < ${finalExpectedLength}`)
      }
      const prefix = finalBuf.subarray(0, finalExpectedLength)
      if (sha256(prefix) !== expectedHash) {
        throw new Error(`post-replace prefix hash mismatch: expected ${expectedHash}`)
      }
      const prefixFrames = scanFrames(prefix)
      if (prefixFrames.length === 0 || prefixFrames.at(-1).end !== prefix.length) {
        throw new Error('post-replace prefix is not complete zstd frames')
      }
      const decoded = decodeLog(prefix, prefixFrames)
      if (decoded.events.length !== lastCapturedSeq + 1) {
        throw new Error(`post-replace event count mismatch: ${decoded.events.length} vs ${lastCapturedSeq + 1}`)
      }
      await formatValidator.fullValidate(decoded.header, decoded.events)
      const actualSignature = surfaceSignatureSha256OfLines(surfaceMessageSignature(decoded.events))
      if (actualSignature !== expectedSurfaceSignatureSha256) {
        throw new Error(`post-replace surface signature mismatch: ${actualSignature} vs ${expectedSurfaceSignatureSha256}`)
      }
      postReplaceInfo = {
        events: decoded.events.length,
        frames: prefixFrames.length,
        surfaceSignatureSha256: actualSignature,
      }
    } catch (error) {
      postReplaceError = error
    }
    if (postReplaceError) {
      return await failPostReplace('post-replace-validation-failed', postReplaceError)
    }
    const appendedBytes = finalBuf.length - finalExpectedLength
    manifest.status = 'replaced'
    manifest.replaced = true
    manifest.replacedAt = isoNow()
    manifest.finalBytesAtVerify = finalBuf.length
    manifest.appendedBytesAtVerify = appendedBytes
    manifest.postReplace = {
      verifiedAt: isoNow(),
      ok: true,
      prefixBytes: finalExpectedLength,
      prefixSha256: expectedHash,
      events: postReplaceInfo.events,
      frames: postReplaceInfo.frames,
      surfaceSignatureSha256: postReplaceInfo.surfaceSignatureSha256,
      expectedSurfaceSignatureSha256,
      surfaceSignatureMatch: true,
      catalogRestoreValidation: true,
      formatRelationshipsValidation: true,
      storeWithImageOffloadProjection: true,
      appendedBytesAtVerify: appendedBytes,
    }
    await persistManifests()

    result.status = 'truncated'
    result.reason = null
    result.archivePath = archivePath
    result.backupPath = backupPath
    result.manifestPath = manifestPath
    result.finalBytes = finalBuf.length
    result.replacementBytes = finalExpectedLength
    result.replacementHash = expectedHash
    result.appendedBytesAtVerify = appendedBytes
    result.delta = { bytes: deltaBytes, frames: deltaFrames, events: deltaEvents.length }
    result.maxSeqAtVerify = lastCapturedSeq
    return result
  } catch (error) {
    result.reason = abortReason ?? 'replace-failed'
    result.error = String(error?.stack ?? error)
    return result
  } finally {
    if (tmpHandle) await tmpHandle.close().catch(() => {})
    if (!renamed) {
      await unlink(tmp).catch(() => {})
      if (manifestWritten) {
        manifest.status = 'aborted'
        manifest.replaced = false
        manifest.abortedReason = result.reason
        manifest.abortedAt = isoNow()
        await persistManifests().catch(() => {})
      }
    }
  }
}

async function restoreFromManifest(manifestFile) {
  const result = { status: 'failed', manifestPath: resolve(manifestFile), at: isoNow() }
  const manifest = JSON.parse(await readFile(manifestFile, 'utf8'))
  const source = manifest.sourcePath
  const candidatePaths = (manifest.format === 'dsh-session-archive/v2'
    ? [manifest.backupPath, manifest.backupFile ? join(BACKUP_DIR, manifest.backupFile) : null]
    : [manifest.archivePath, manifest.backupPath, manifest.archiveFile ? join(ARCHIVE_DIR, manifest.archiveFile) : null, manifest.backupFile ? join(BACKUP_DIR, manifest.backupFile) : null]
  ).filter(Boolean)
  let chosen = null
  let buf = null
  for (const p of candidatePaths) {
    if (!existsSync(p)) continue
    const st = await stat(p)
    if (st.size !== manifest.originalBytes) continue
    const data = await readFile(p)
    if (sha256(data) === manifest.originalSha256) { chosen = p; buf = data; break }
  }
  if (!chosen || !buf) {
    result.reason = 'no-verified-archive-copy'
    await log('error', 'restore-failed', { manifestFile, reason: result.reason })
    return result
  }
  result.restoreSource = chosen
  result.sourcePath = source
  const cur = await stat(source).catch(() => null)
  if (!cur) { result.reason = 'target-missing'; return result }
  if (!FORCE && manifest.replacedAt) {
    const replacedMs = Date.parse(manifest.replacedAt)
    if (Number.isFinite(replacedMs) && cur.mtimeMs > replacedMs + 2000) {
      result.reason = 'target-changed-after-truncation-use-force'
      await log('warn', 'restore-refused', { ...result, targetMtimeMs: cur.mtimeMs, replacedAt: manifest.replacedAt })
      return result
    }
  }
  const tmp = `${source}.restore-${compactStamp()}.tmp`
  await writeDurable(tmp, buf)
  const pre = await stat(source)
  if (pre.size !== cur.size || pre.mtimeMs !== cur.mtimeMs) {
    await unlink(tmp).catch(() => {})
    result.reason = 'target-changed-during-restore'
    return result
  }
  await rename(tmp, source)
  const final = await readFile(source)
  if (final.length !== manifest.originalBytes || sha256(final) !== manifest.originalSha256) {
    result.reason = 'restore-verification-failed'
    await log('error', 'restore-failed', result)
    return result
  }
  result.status = 'restored'
  result.bytes = final.length
  result.sha256 = manifest.originalSha256
  await log('info', 'restore-done', result)
  return result
}

async function findSessionLogs(root) {
  const found = []
  async function walk(dir, depth) {
    if (depth > 8) return
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const p = join(dir, entry.name)
      if (entry.isDirectory()) await walk(p, depth + 1)
      else if (entry.isFile() && entry.name === SESSION_LOG_NAME) found.push(p)
    }
  }
  await walk(root, 0)
  return found
}

function archiveTimestampMs(name, kind) {
  let match = name.match(kind === 'session' ? SESSION_ARCHIVE_FILE_RE : SESSION_MANIFEST_FILE_RE)
  if (match) {
    const t = match[1]
    const ms = new Date(Number(t.slice(0, 4)), Number(t.slice(4, 6)) - 1, Number(t.slice(6, 8)),
      Number(t.slice(9, 11)), Number(t.slice(11, 13)), Number(t.slice(13, 15))).getTime()
    return Number.isFinite(ms) ? ms : undefined
  }
  match = kind === 'legacy' ? name.match(/__(\d{8})T(\d{2})(\d{2})(\d{2})(\d{3})Z\.(?:jsonl\.zstd|manifest\.json)$/) : undefined
  if (match) {
    const ms = Date.UTC(Number(match[1].slice(0, 4)), Number(match[1].slice(4, 6)) - 1, Number(match[1].slice(6, 8)),
      Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5]))
    return Number.isFinite(ms) ? ms : undefined
  }
  return undefined
}

async function cleanupArchives(now = Date.now()) {
  const result = { dir: ARCHIVE_DIR, retentionDays: RETENTION_DAYS, deleted: [], kept: 0, skipped: 0, errors: [] }
  let entries
  try {
    entries = await readdir(ARCHIVE_DIR, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return result
    result.errors.push(String(error?.message ?? error))
    return result
  }
  const cutoff = now - RETENTION_MS
  const archiveRoot = resolve(ARCHIVE_DIR)
  const consider = async (p, stampMs, inScope) => {
    if (!inScope || stampMs === undefined || !resolve(p).startsWith(archiveRoot + sep)) { result.skipped++; return }
    try {
      const st = await stat(p)
      if (!st.isFile()) { result.skipped++; return }
      if (stampMs <= cutoff) {
        await unlink(p)
        result.deleted.push({ path: p, bytes: st.size, timestamp: new Date(stampMs).toISOString() })
      } else {
        result.kept++
      }
    } catch (error) {
      result.errors.push(`${p}: ${error?.message ?? error}`)
    }
  }
  for (const entry of entries) {
    const p = join(ARCHIVE_DIR, entry.name)
    if (entry.isFile()) {
      // Legacy flat layout from before the per-session archive convention.
      await consider(p, entry.name && LEGACY_ARCHIVE_FILE_RE.test(entry.name) ? archiveTimestampMs(entry.name, 'legacy') : undefined, LEGACY_ARCHIVE_FILE_RE.test(entry.name))
      continue
    }
    if (!entry.isDirectory()) { result.skipped++; continue }
    let children
    try { children = await readdir(p, { withFileTypes: true }) } catch (error) {
      result.errors.push(`${p}: ${error?.message ?? error}`); continue
    }
    for (const child of children) {
      if (!child.isFile()) { result.skipped++; continue }
      const cp = join(p, child.name)
      const kind = SESSION_ARCHIVE_FILE_RE.test(child.name) ? 'session' : SESSION_MANIFEST_FILE_RE.test(child.name) ? 'manifest' : null
      if (kind === null) { result.skipped++; continue }
      await consider(cp, archiveTimestampMs(child.name, kind), true)
    }
  }
  return result
}

async function cleanupBackups(now = Date.now()) {
  const result = { dir: BACKUP_DIR, retentionDays: BACKUP_RETENTION_DAYS, deleted: [], kept: 0, skipped: 0, errors: [] }
  let entries
  try {
    entries = await readdir(BACKUP_DIR, { withFileTypes: true })
  } catch (error) {
    if (error?.code === 'ENOENT') return result
    result.errors.push(String(error?.message ?? error))
    return result
  }
  const cutoff = now - BACKUP_RETENTION_MS
  for (const entry of entries) {
    const p = join(BACKUP_DIR, entry.name)
    const match = entry.isFile() ? entry.name.match(BACKUP_FILE_RE) ?? entry.name.match(BACKUP_MANIFEST_FILE_RE) : null
    if (!match) { result.skipped++; continue }
    const stampMs = Date.UTC(Number(match[2].slice(0, 4)), Number(match[2].slice(4, 6)) - 1, Number(match[2].slice(6, 8)),
      Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]))
    if (!Number.isFinite(stampMs)) { result.skipped++; continue }
    try {
      const st = await stat(p)
      if (!st.isFile()) { result.skipped++; continue }
      if (stampMs <= cutoff) {
        await unlink(p)
        result.deleted.push({ path: p, bytes: st.size, timestamp: new Date(stampMs).toISOString() })
      } else {
        result.kept++
      }
    } catch (error) {
      result.errors.push(`${p}: ${error?.message ?? error}`)
    }
  }
  return result
}

async function acquireLock() {
  await mkdir(STATE_DIR, { recursive: true })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(LOCK_FILE, 'wx', 0o600)
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: isoNow(), tool: 'session-log-autotruncate' }))
      } finally {
        await handle.close()
      }
      return true
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      let stale = false
      try {
        const raw = await readFile(LOCK_FILE, 'utf8')
        const held = JSON.parse(raw)
        const age = Date.now() - Date.parse(held.startedAt)
        let alive = false
        if (Number.isInteger(held.pid)) {
          try { process.kill(held.pid, 0); alive = true } catch { alive = false }
        }
        if (!alive || !(age >= 0) || age > MAX_LOCK_AGE_MS) stale = true
      } catch {
        stale = true
      }
      if (stale) {
        await unlink(LOCK_FILE).catch(() => {})
        continue
      }
      return false
    }
  }
  return false
}

async function releaseLock() {
  try {
    const raw = await readFile(LOCK_FILE, 'utf8')
    const held = JSON.parse(raw)
    if (held.pid === process.pid) await unlink(LOCK_FILE)
  } catch { /* ignore */ }
}

async function main() {
  if (RESTORE_MANIFEST) {
    const res = await restoreFromManifest(RESTORE_MANIFEST)
    if (!DRY_RUN) console.log(JSON.stringify(res))
    process.exitCode = res.status === 'restored' ? 0 : 1
    return
  }
  const run = { runId: compactStamp(), startedAt: isoNow(), dryRun: DRY_RUN, cleanup: null, candidates: [] }
  if (!DRY_RUN) {
    const locked = await acquireLock()
    if (!locked) {
      await log('info', 'run-skipped', { reason: 'another instance is running' })
      return
    }
  }
  const startedAt = Date.now()
  try {
    await log('info', 'run-start', {
      dryRun: DRY_RUN, thresholdBytes: THRESHOLD_BYTES, retentionDays: RETENTION_DAYS,
      backupRetentionDays: BACKUP_RETENTION_DAYS,
      settleMs: SETTLE_MS, commitWaitMs: COMMIT_WAIT_MS, sessionsRoot: SESSIONS_ROOT,
      archiveDir: ARCHIVE_DIR, backupDir: BACKUP_DIR, targetOnly: TARGET_ONLY ?? null,
    })

    if (!NO_CLEANUP) {
      run.cleanup = await cleanupArchives()
      if (run.cleanup.deleted.length > 0 || run.cleanup.errors.length > 0) {
        await log(run.cleanup.errors.length ? 'warn' : 'info', 'archive-cleanup', {
          deleted: run.cleanup.deleted, kept: run.cleanup.kept, skipped: run.cleanup.skipped, errors: run.cleanup.errors,
        })
      }
      run.backupCleanup = await cleanupBackups()
      if (run.backupCleanup.deleted.length > 0 || run.backupCleanup.errors.length > 0) {
        await log(run.backupCleanup.errors.length ? 'warn' : 'info', 'backup-cleanup', {
          deleted: run.backupCleanup.deleted, kept: run.backupCleanup.kept, skipped: run.backupCleanup.skipped, errors: run.backupCleanup.errors,
        })
      }
    }

    let candidates
    if (TARGET_ONLY) {
      candidates = [resolve(TARGET_ONLY)]
    } else {
      let paths = []
      try { paths = await findSessionLogs(SESSIONS_ROOT) } catch (error) {
        await log('error', 'scan-failed', { error: String(error?.message ?? error) })
      }
      const stats = []
      for (const p of paths) {
        try {
          const st = await stat(p)
          if (st.size > THRESHOLD_BYTES) stats.push({ path: p, size: st.size, mtimeMs: st.mtimeMs })
        } catch { /* disappeared */ }
      }
      stats.sort((a, b) => b.size - a.size)
      candidates = stats.map((s) => s.path)
      await log('info', 'scan-summary', { totalLogs: paths.length, overThreshold: candidates.length, candidates: stats.map((s) => ({ path: s.path, size: s.size })) })
    }

    for (const target of candidates) {
      let res
      try {
        res = await truncateOne(target, { dryRun: DRY_RUN, force: FORCE || Boolean(TARGET_ONLY) })
      } catch (error) {
        res = { target, status: 'error', reason: 'unexpected', error: String(error?.stack ?? error) }
      }
      run.candidates.push(res)
      await log(res.status === 'truncated' || res.status === 'dry-run' ? 'info' : 'warn', 'candidate-result', {
        target, status: res.status, reason: res.reason,
        originalBytes: res.originalBytes, replacementBytes: res.replacementBytes,
        finalBytes: res.finalBytes, archivePath: res.archivePath, backupPath: res.backupPath,
        manifestPath: res.manifestPath, counts: res.counts, delta: res.delta, error: res.error,
      })
    }

    run.finishedAt = isoNow()
    run.durationMs = Date.now() - startedAt
    run.status = run.candidates.some((c) => c.status === 'truncated') ? 'truncated'
      : run.candidates.length > 0 ? 'no-change' : 'idle'
    if (!DRY_RUN) {
      await mkdir(STATE_DIR, { recursive: true })
      await writeFile(STATUS_FILE, asciiJson(run))
    }
    await log('info', 'run-end', {
      status: run.status, durationMs: run.durationMs,
      cleaned: run.cleanup?.deleted?.length ?? 0,
      backupCleaned: run.backupCleanup?.deleted?.length ?? 0,
      truncated: run.candidates.filter((c) => c.status === 'truncated').length,
      candidates: run.candidates.map((c) => ({ target: c.target, status: c.status, reason: c.reason })),
    })
  } finally {
    if (!DRY_RUN) await releaseLock()
  }
}

main().catch(async (error) => {
  await log('error', 'fatal', { error: String(error?.stack ?? error) })
  process.exitCode = 1
})
