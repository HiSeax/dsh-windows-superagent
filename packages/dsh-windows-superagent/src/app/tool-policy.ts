/** Role tool policy: defaults, name validation, catalog composition, and live config writes. */
import { Service, type Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-agent'
import type { ScopeKey } from '@deepseek-ai/dsh-scope'

/** The shell name is platform-specific; DSH registers `pwsh` on Windows and `bash` elsewhere. */
export const SHELL_TOOL = process.platform === 'win32' ? 'pwsh' : 'bash'
/** Existing main-Session allow: eight tools, including the platform shell. */
export const DEFAULT_ORCHESTRATOR_TOOLS: readonly string[] = ['skill', SHELL_TOOL, 'read', 'read_image', 'job_output', 'job_list',
  'job_kill', 'ask_user_question']
/** Existing Executor allow: twenty work tools, unchanged on first install. */
export const DEFAULT_WORKER_TOOLS: readonly string[] = ['read', 'write', 'edit', 'read_image', 'glob', 'grep', 'bash', 'pwsh',
  'job_output', 'job_list', 'job_kill', 'web_search', 'web_fetch', 'skill', 'todo_write', 'subagent', 'list_subagent_models',
  'send_message', 'list_agents', 'interrupt_agent']
/** Tools registered in a Session's own scope that no role mask may remove. */
export const MANDATORY_TOOLS: readonly string[] = ['orchestrator_team_report']
/** Durable writes must only be enabled by an explicit user choice, never by a default. */
export const MEMORY_WRITE_TOOLS: readonly string[] = ['mnemon_runtime_memory', 'mnemon_document_create', 'mnemon_document_manage',
  'mnemon_remember', 'mnemon_link', 'mnemon_forget', 'mnemon_memory_body_create', 'mnemon_memory_body_update',
  'mnemon_memory_body_merge', 'mnemon_view_action']
/** Every tool dsh-mnemon registers; member Sessions see and call none of them, while the main Session keeps its own copy. */
export const MNEMON_TOOLS: readonly string[] = ['mnemon_view_route', 'mnemon_view_action', 'mnemon_memory_bodies', 'mnemon_recall',
  'mnemon_related', 'mnemon_status', 'mnemon_document_search', 'mnemon_document_create', 'mnemon_document_manage',
  'mnemon_runtime_memory', 'mnemon_remember', 'mnemon_link', 'mnemon_forget', 'mnemon_memory_body_create',
  'mnemon_memory_body_update', 'mnemon_memory_body_merge', 'mnemon_subagent_result']
/** The profile entry whose volatile Config fields carry the role allow lists. */
export const PLUGIN_ENTRY = 'dsh-windows-superagent'

export type ToolRole = 'orchestrator' | 'worker'
export type ToolSource = 'global' | 'preset' | 'session'
export interface ToolCatalogEntry { name: string; description?: string; source: ToolSource; write: boolean; defaultFor: ToolRole[] }
export interface ToolCatalogView { tools: ToolCatalogEntry[]; mandatory: readonly string[]; defaults: Record<ToolRole, readonly string[]> }
export interface ToolPolicyView { orchestrator: string[]; worker: string[]; defaults: Record<ToolRole, readonly string[]>;
  mandatory: readonly string[]; wakeOnTeammateReport: boolean; revision: number }

/** Resolve configured names for a role: known names keep their order, unknown names never reach `tools.restrict`. */
export function resolveToolAllow(configured: readonly string[], available: ReadonlySet<string>, fallback: readonly string[]): string[] {
  const seen = new Set<string>()
  const allowed = configured.filter(name => available.has(name) && !seen.has(name) && !!seen.add(name))
  if (configured.length > 0 && allowed.length === 0) return fallback.filter(name => available.has(name) && !seen.has(name) && !!seen.add(name))
  return allowed
}
/** Names a settings save cannot accept: not currently registered and not already configured for a role. */
export function unknownToolNames(names: readonly string[], known: ReadonlySet<string>): string[] {
  return [...new Set(names)].filter(name => !known.has(name))
}
/** Deduplicate schemas from all scopes into one catalog, labelling where each name first appeared. */
export function catalogTools(scopes: readonly { source: ToolSource; schemas: readonly { name: string; description?: string }[] }[],
  defaults: Record<ToolRole, readonly string[]>): ToolCatalogEntry[] {
  const known = new Map<string, ToolCatalogEntry>()
  for (const { source, schemas } of scopes) for (const schema of schemas) {
    if (!schema.name || schema.name === 'run_code') continue
    const previous = known.get(schema.name)
    if (previous) {
      if (!previous.description && schema.description) previous.description = schema.description
      continue
    }
    const entry: ToolCatalogEntry = { name: schema.name, source, write: MEMORY_WRITE_TOOLS.includes(schema.name),
      defaultFor: (Object.keys(defaults) as ToolRole[]).filter(role => defaults[role].includes(schema.name)) }
    if (schema.description) entry.description = schema.description
    known.set(schema.name, entry)
  }
  for (const name of MANDATORY_TOOLS) if (!known.has(name)) known.set(name, { name, source: 'session', write: false, defaultFor: [] })
  return [...known.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** A role tool policy operation refused by the live catalog, settings revision or settings service state. */
export class ToolPolicyError extends Error {
  constructor(message: string, readonly code: 'tool-policy/unknown' | 'tool-policy/conflict' | 'tool-policy/unavailable') { super(message) }
}

interface VolatileList { get(): readonly string[] }
interface ToolConfig { orchestratorTools: { allow: VolatileList }; workerTools: { allow: VolatileList }; wakeOnTeammateReport: { get(): boolean } }
interface PresetRegistry { acquireScope(id: string): Promise<{ key: ScopeKey; [Symbol.asyncDispose](): Promise<void> }> }

/** Reads the live allow lists, composes the full tool catalog, and writes validated changes through DSH's settings service. */
export class ToolPolicy extends Service {
  static inject = ['settings', 'agentPresets']
  constructor(ctx: Context, private readonly config: ToolConfig, private readonly reapply: () => Promise<void> | void) { super(ctx, 'superagentToolPolicy') }
  private get settings(): import('@deepseek-ai/dsh-settings').SettingsForms { return this.ctx.get('settings')! }
  private get presets() { return this.ctx.get('agentPresets') as unknown as PresetRegistry }
  private defaults(): Record<ToolRole, readonly string[]> { return { orchestrator: DEFAULT_ORCHESTRATOR_TOOLS, worker: DEFAULT_WORKER_TOOLS } }
  view(): ToolPolicyView {
    const descriptor = this.settings.describe().find(row => row.ns === PLUGIN_ENTRY)
    if (!descriptor) throw new ToolPolicyError(`No settings form for ${PLUGIN_ENTRY}`, 'tool-policy/unavailable')
    return { orchestrator: [...this.config.orchestratorTools.allow.get()], worker: [...this.config.workerTools.allow.get()],
      defaults: this.defaults(), mandatory: MANDATORY_TOOLS, wakeOnTeammateReport: this.config.wakeOnTeammateReport.get(),
      revision: descriptor.revision }
  }
  async catalog(): Promise<ToolCatalogView> {
    const scopes: { source: ToolSource; schemas: readonly { name: string; description?: string }[] }[] = [
      { source: 'global', schemas: this.ctx.tools.schemas() },
    ]
    const presets = [['dsh-windows-superagent-router', 'preset'], ['dsh-windows-superagent-worker', 'preset']] as const
    for (const [id, source] of presets) {
      const lease = await this.presets.acquireScope(id)
      try { scopes.push({ source, schemas: this.ctx.tools.schemas(lease.key) }) }
      finally { await lease[Symbol.asyncDispose]() }
    }
    return { tools: catalogTools(scopes, this.defaults()), mandatory: MANDATORY_TOOLS, defaults: this.defaults() }
  }
  /** The tools a live Session's own scope currently sees after role restrictions. */
  async surface(sessionId: string): Promise<{ sessionId: string; tools: string[] }> {
    const agent = this.ctx.get('agents')?.get(sessionId as never)
    if (!agent) throw new ToolPolicyError(`No live Session: ${sessionId}`, 'tool-policy/unavailable')
    const names = [...new Set([...(await this.catalog()).tools.map(tool => tool.name), ...MANDATORY_TOOLS])]
    // `get(name, agent)` applies the agent scope's restrictions without projecting every own tool's JSON Schema,
    // which can contain lossless-hostile constructs the model-facing `schemas()` projection rejects.
    const tools = names.filter(name => this.ctx.tools.get(name, agent) !== undefined).sort((a, b) => a.localeCompare(b))
    return { sessionId, tools }
  }
  async save(input: { orchestrator: string[]; worker: string[]; wakeOnTeammateReport?: boolean; revision?: number }): Promise<ToolPolicyView> {
    const current = this.view()
    const catalog = await this.catalog()
    const known = new Set([...catalog.tools.map(tool => tool.name), ...MANDATORY_TOOLS, ...current.orchestrator, ...current.worker])
    const unknown = unknownToolNames([...input.orchestrator, ...input.worker], known)
    if (unknown.length) throw new ToolPolicyError(`Unknown tools: ${unknown.join(', ')}`, 'tool-policy/unknown')
    const orchestrator = input.orchestrator.filter(name => !MANDATORY_TOOLS.includes(name))
    const worker = input.worker.filter(name => !MANDATORY_TOOLS.includes(name))
    const revision = input.revision ?? current.revision
    const patch = { orchestratorTools: { allow: orchestrator }, workerTools: { allow: worker },
      ...(input.wakeOnTeammateReport === undefined ? {} : { wakeOnTeammateReport: input.wakeOnTeammateReport }) }
    await this.settings.update(PLUGIN_ENTRY, patch, revision)
    await this.reapply()
    return this.view()
  }
}
