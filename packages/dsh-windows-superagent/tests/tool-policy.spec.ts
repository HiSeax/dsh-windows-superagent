import { describe, expect, it } from 'vitest'
import { DEFAULT_ORCHESTRATOR_TOOLS, DEFAULT_WORKER_TOOLS, MANDATORY_TOOLS, catalogTools, resolveToolAllow, unknownToolNames } from '../src/app/tool-policy.ts'

const schema = (name: string, description = ''): { name: string; description: string } => ({ name, description })

describe('role tool policy defaults', () => {
  it('keeps the existing eight- and twenty-tool defaults', () => {
    expect(DEFAULT_ORCHESTRATOR_TOOLS).toHaveLength(8)
    expect(DEFAULT_ORCHESTRATOR_TOOLS).toContain(process.platform === 'win32' ? 'pwsh' : 'bash')
    expect(DEFAULT_ORCHESTRATOR_TOOLS).toContain('ask_user_question')
    expect(DEFAULT_WORKER_TOOLS).toHaveLength(20)
    expect(DEFAULT_WORKER_TOOLS).toContain('web_fetch')
    expect(MANDATORY_TOOLS).toEqual(['orchestrator_team_report'])
  })
})

describe('resolveToolAllow', () => {
  it('keeps configured names in order and drops names the current scopes cannot register', () => {
    expect(resolveToolAllow(['mcp__argo__argo_search', 'nope', 'mnemon_recall'],
      new Set(['mcp__argo__argo_search', 'mnemon_recall', 'read']), DEFAULT_ORCHESTRATOR_TOOLS))
      .toEqual(['mcp__argo__argo_search', 'mnemon_recall'])
  })
  it('falls back to defaults only when a non-empty config has no valid names', () => {
    expect(resolveToolAllow(['nope'], new Set(['read', 'skill']), ['read', 'skill'])).toEqual(['read', 'skill'])
    expect(resolveToolAllow([], new Set(['read', 'skill']), ['read', 'skill'])).toEqual([])
  })
  it('does not emit duplicate names', () => {
    expect(resolveToolAllow(['read', 'read'], new Set(['read']), ['read'])).toEqual(['read'])
  })
})

describe('unknownToolNames', () => {
  it('rejects bare MCP aliases and accepts the registered public name', () => {
    expect(unknownToolNames(['argo_search', 'mcp__argo__argo_search', 'read'], new Set(['mcp__argo__argo_search', 'read'])))
      .toEqual(['argo_search'])
  })
})

describe('catalogTools', () => {
  it('unions scopes, labels sources, flags durable memory writes, and keeps the mandatory tool', () => {
    const catalog = catalogTools([
      { source: 'global', schemas: [schema('mcp__argo__argo_search', 'Search'), schema('mnemon_remember', 'Save'), schema('read')] },
      { source: 'preset', schemas: [schema('read'), schema('pwsh'), schema('web_fetch')] },
      { source: 'session', schemas: [schema('orchestrator_team_report', 'Report')] },
    ], { orchestrator: DEFAULT_ORCHESTRATOR_TOOLS, worker: DEFAULT_WORKER_TOOLS })
    expect(catalog.map(tool => tool.name)).toEqual(['mcp__argo__argo_search', 'mnemon_remember', 'orchestrator_team_report', 'pwsh', 'read', 'web_fetch'])
    expect(catalog.find(tool => tool.name === 'read')?.source).toBe('global')
    expect(catalog.find(tool => tool.name === 'pwsh')?.source).toBe('preset')
    expect(catalog.find(tool => tool.name === 'mnemon_remember')?.write).toBe(true)
    expect(catalog.find(tool => tool.name === 'read')?.write).toBe(false)
    expect(catalog.find(tool => tool.name === 'orchestrator_team_report')?.source).toBe('session')
    expect(catalog.find(tool => tool.name === 'mcp__argo__argo_search')?.defaultFor).toEqual([])
    expect(catalog.find(tool => tool.name === 'read')?.defaultFor).toEqual(['orchestrator', 'worker'])
  })
})
