import { Context } from '@deepseek-ai/cordis'
import { bindScopeParent } from '@deepseek-ai/dsh-scope'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_ORCHESTRATOR_TOOLS, DEFAULT_WORKER_TOOLS, ToolPolicy, ToolPolicyError } from '../src/app/tool-policy.ts'
import { reference } from './fixtures/deployment.ts'

const config = () => ({ orchestratorTools: { allow: reference([...DEFAULT_ORCHESTRATOR_TOOLS]) },
  workerTools: { allow: reference([...DEFAULT_WORKER_TOOLS]) }, wakeOnTeammateReport: reference(true) })

function setup() {
  const ctx = new Context()
  const registry = new Map<string, { name: string; description: string }>()
  for (const name of ['mcp__argo__argo_search', 'mnemon_recall', 'mnemon_remember', 'read', 'pwsh']) registry.set(name, { name, description: `${name} tool` })
  const agentCtx = new Context()
  const agent = { id: 'agent-1', ctx: agentCtx }
  bindScopeParent(agent, {})
  const schemas = (scope?: object) => scope ? [{ name: 'mcp__argo__argo_search', description: 'Search' }] : [...registry.values()]
  ctx.reflect.provide('tools', { schemas, getAll: schemas,
    get: (name: string, scope?: object) => scope === agent && name === 'mcp__argo__argo_search' ? { name } : undefined })
  ctx.reflect.provide('agents', { list: () => [], get: (id: string) => id === 'agent-1' ? agent : undefined })
  const key = {}
  ctx.reflect.provide('agentPresets', { acquireScope: async () => ({ key, [Symbol.asyncDispose]: async () => {} }) })
  const updates: object[] = []
  let revision = 3
  ctx.reflect.provide('settings', { describe: () => [{ ns: 'dsh-windows-superagent', revision }],
    update: async (_ns: string, patch: object, expected?: number) => {
      if (expected !== revision) throw new Error('conflict')
      updates.push(patch); revision++
      const value = patch as { orchestratorTools: { allow: string[] }; workerTools: { allow: string[] }; wakeOnTeammateReport?: boolean }
      conf.orchestratorTools.allow.set(value.orchestratorTools.allow)
      conf.workerTools.allow.set(value.workerTools.allow)
      if (value.wakeOnTeammateReport !== undefined) conf.wakeOnTeammateReport.set(value.wakeOnTeammateReport)
    } })
  const conf = config()
  const reapply = vi.fn(async () => {})
  return { ctx, conf, reapply, updates, policy: new ToolPolicy(ctx, conf, reapply) }
}

describe('ToolPolicy service', () => {
  it('reads the volatile allow lists and the settings revision', () => {
    const { policy } = setup()
    expect(policy.view()).toMatchObject({ orchestrator: [...DEFAULT_ORCHESTRATOR_TOOLS], worker: [...DEFAULT_WORKER_TOOLS], revision: 3, wakeOnTeammateReport: true })
  })
  it('composes a catalog with the registered MCP public name and memory-write flag', async () => {
    const { policy } = setup()
    const catalog = await policy.catalog()
    expect(catalog.tools.find(tool => tool.name === 'mcp__argo__argo_search')).toMatchObject({ source: 'global', write: false })
    expect(catalog.tools.find(tool => tool.name === 'mnemon_remember')).toMatchObject({ source: 'global', write: true })
    expect(catalog.mandatory).toEqual(['orchestrator_team_report'])
  })
  it('saves known names through settings and re-decorates live Sessions', async () => {
    const { policy, conf, reapply, updates } = setup()
    const saved = await policy.save({ orchestrator: ['mcp__argo__argo_search', 'mnemon_recall'], worker: ['read'], revision: 3 })
    expect(saved.revision).toBe(4)
    expect(conf.orchestratorTools.allow.get()).toEqual(['mcp__argo__argo_search', 'mnemon_recall'])
    expect(updates).toEqual([{ orchestratorTools: { allow: ['mcp__argo__argo_search', 'mnemon_recall'] }, workerTools: { allow: ['read'] } }])
    expect(reapply).toHaveBeenCalledOnce()
  })
  it('saves the wake switch through the same volatile settings revision', async () => {
    const { policy, conf, updates } = setup()
    const saved = await policy.save({ orchestrator: [...DEFAULT_ORCHESTRATOR_TOOLS], worker: [...DEFAULT_WORKER_TOOLS], wakeOnTeammateReport: false, revision: 3 })
    expect(saved.wakeOnTeammateReport).toBe(false)
    expect(conf.wakeOnTeammateReport.get()).toBe(false)
    expect(updates[0]).toMatchObject({ wakeOnTeammateReport: false })
  })
  it('returns the live model-facing tools for an agent scope', async () => {
    const { policy } = setup()
    expect(await policy.surface('agent-1')).toEqual({ sessionId: 'agent-1', tools: ['mcp__argo__argo_search'] })
    await expect(policy.surface('missing')).rejects.toMatchObject({ code: 'tool-policy/unavailable' })
  })
  it('rejects bare MCP aliases before writing', async () => {
    const { policy, updates } = setup()
    await expect(policy.save({ orchestrator: ['argo_search'], worker: [] })).rejects.toBeInstanceOf(ToolPolicyError)
    expect(updates).toEqual([])
  })
})
