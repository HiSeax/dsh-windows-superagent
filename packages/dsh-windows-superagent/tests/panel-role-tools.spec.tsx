// @vitest-environment jsdom
// Role tool allow lists for the orchestrator and workers.
import { expect, it } from 'vitest'
import { zh } from '../src/client/locales.ts'
import { usePanel, at, mount, all, find, click, text } from './fixtures/panel.tsx'
import { server } from './fixtures/panel-server.ts'

usePanel()

const SHELL = process.platform === 'win32' ? 'pwsh' : 'bash'
const ORCHESTRATOR_DEFAULT = ['skill', SHELL, 'read', 'read_image', 'job_output', 'job_list', 'job_kill', 'ask_user_question']
const WORKER_DEFAULT = ['read', 'write', 'edit', 'read_image', 'glob', 'grep', 'bash', 'pwsh', 'job_output', 'job_list',
  'job_kill', 'web_search', 'web_fetch', 'skill', 'todo_write', 'subagent', 'list_subagent_models', 'send_message',
  'list_agents', 'interrupt_agent']
const WRITE_TOOLS = ['mnemon_remember', 'mnemon_runtime_memory', 'mnemon_document_create', 'mnemon_document_manage',
  'mnemon_memory_body_create', 'mnemon_memory_body_update', 'mnemon_memory_body_merge', 'mnemon_link', 'mnemon_forget',
  'mnemon_view_action']

/** Add the memory write tools the shared catalog fixture does not list, all as unchecked candidates. */
function addWriteTools(): void {
  for (const name of WRITE_TOOLS) if (!server.roleToolsCatalog.some(tool => tool.name === name)) {
    server.roleToolsCatalog.push({ name, description: `${name} tool`, source: 'global', write: true, defaultFor: [] })
  }
}
const switches = (role: 'orchestrator' | 'worker') => all(`[data-role="${role}"] [role="switch"]`)
const checked = (role: 'orchestrator' | 'worker') => all(`[data-role="${role}"] [role="switch"][aria-checked="true"]`)

it('renders both role columns with the saved allow lists and real tool names', async () => {
  at({ page: 'settings', query: { group: 'tools' } })
  await mount()
  expect(text()).toContain(zh['settingsGroup.tools'])
  expect(switches('orchestrator').length).toBeGreaterThan(8)
  expect(checked('orchestrator')).toHaveLength(8)
  expect(checked('worker')).toHaveLength(20)
  expect(all('[data-role="orchestrator"] .dt-count').map(count => count.textContent)).toEqual(['8'])
  expect(all('[data-role="worker"] .dt-count').map(count => count.textContent)).toEqual(['20'])
  expect(text()).toContain(zh.roleToolsDefault)
  expect(text()).toContain(zh.roleToolsWrite)
  expect(find('mcp__argo__argo_search', '[role="switch"]')).toBeTruthy()
  expect(find('mcp__argo__argo_search', '[data-role="worker"] [role="switch"]')).toBeTruthy()
  expect(server.requests.some(request => request.method === 'GET' && request.path === 'orchestrator/tools')).toBe(true)
  expect(server.requests.some(request => request.method === 'GET' && request.path === 'orchestrator/tools/catalog')).toBe(true)
  // The page states the user's write constraint where it is visible, not only in a tooltip.
  expect(text()).toContain(zh['roleToolsWritePolicy'])
  expect(text()).toContain(zh['roleTools.source.global'])
  expect(text()).toContain('mcp__argo__argo_search tool')
})

it('shows the wake-on-report switch and saves it with the allow lists', async () => {
  at({ page: 'settings', query: { group: 'tools' } })
  await mount()
  const wake = all('[data-setting="wake-on-teammate-report"] [role="switch"]')[0]
  expect(wake?.getAttribute('aria-checked')).toBe('true')
  expect(text()).toContain(zh.roleToolsWakeHint)
  await click(wake!)
  await click(find(zh.save))
  const body = server.requests.find(request => request.method === 'PUT' && request.path === 'orchestrator/tools')?.body as { wakeOnTeammateReport?: boolean }
  expect(body.wakeOnTeammateReport).toBe(false)
  expect(server.roleTools.wakeOnTeammateReport).toBe(false)
})

it('checks the current allow lists rather than the defaults', async () => {
  server.roleTools.orchestrator = ['read', 'skill']
  server.roleTools.worker = ['read', 'write']
  at({ page: 'settings', query: { group: 'tools' } })
  await mount()
  expect(checked('orchestrator')).toHaveLength(2)
  expect(checked('worker')).toHaveLength(2)
  expect(all('[data-role="orchestrator"] .dt-count').map(count => count.textContent)).toEqual(['2'])
  expect(find('read', '[data-role="worker"] [role="switch"]').getAttribute('aria-checked')).toBe('true')
})

it('keeps write tools unchecked by default, saves only the two allow lists, and reads the saved state back', async () => {
  addWriteTools()
  at({ page: 'settings', query: { group: 'tools' } })
  await mount()
  for (const name of WRITE_TOOLS) expect(find(name, '[data-role="worker"] [role="switch"]').getAttribute('aria-checked'))
    .toBe('false')
  expect(find('mnemon_remember', '[data-role="orchestrator"] [role="switch"]').getAttribute('aria-checked')).toBe('false')
  await click(find('mnemon_remember', '[data-role="worker"] [role="switch"]'))
  await click(find(zh.save))
  const saves = server.requests.filter(request => request.method === 'PUT' && request.path === 'orchestrator/tools')
  expect(saves).toHaveLength(1)
  const body = saves[0]!.body as { orchestrator: string[]; worker: string[]; revision: number; mandatory?: unknown }
  expect(body.orchestrator).toEqual(ORCHESTRATOR_DEFAULT)
  expect(body.worker).toEqual([...WORKER_DEFAULT, 'mnemon_remember'])
  expect(body.revision).toBe(7)
  expect(body).not.toHaveProperty('mandatory')
  expect(body.orchestrator).not.toContain('orchestrator_team_report')
  expect(body.worker).not.toContain('orchestrator_team_report')
  // The page refetches the allow state after saving.
  expect(server.requests.filter(request => request.method === 'GET' && request.path === 'orchestrator/tools').length).toBeGreaterThan(1)
  expect(find('mnemon_remember', '[data-role="worker"] [role="switch"]').getAttribute('aria-checked')).toBe('true')
})

it('shows orchestrator_team_report checked and disabled outside the allow columns', async () => {
  at({ page: 'settings', query: { group: 'tools' } })
  await mount()
  const report = find('orchestrator_team_report', '[role="switch"]')
  expect(report.getAttribute('aria-checked')).toBe('true')
  expect((report as HTMLButtonElement).disabled).toBe(true)
  // It is a mandatory row, not one of the ordinary role tools.
  expect(all('[data-role] [data-tool="orchestrator_team_report"]')).toHaveLength(0)
  expect(checked('orchestrator')).toHaveLength(8)
  expect(checked('worker')).toHaveLength(20)
})

it('shows argo tools by their registered mcp__ name, not a bare alias', async () => {
  at({ page: 'settings', query: { group: 'tools' } })
  await mount()
  expect(find('mcp__argo__argo_search', '[role="switch"]')).toBeTruthy()
  expect(all('[role="switch"]').some(element => element.getAttribute('aria-label') === 'argo_search')).toBe(false)
})

it('keeps an allow name that this catalog did not return, and saves it again', async () => {
  server.roleTools.worker = [...WORKER_DEFAULT, 'mnemon_not_in_catalog']
  at({ page: 'settings', query: { group: 'tools' } })
  await mount()
  expect(find('mnemon_not_in_catalog', '[data-role="worker"] [role="switch"]').getAttribute('aria-checked')).toBe('true')
  expect(text()).toContain(zh.roleToolsKept)
  // Any other edit still saves the retained grant.
  await click(find('mnemon_remember', '[data-role="worker"] [role="switch"]'))
  await click(find(zh.save))
  const body = server.requests.find(request => request.method === 'PUT' && request.path === 'orchestrator/tools')?.body as { worker: string[] }
  expect(body.worker).toContain('mnemon_not_in_catalog')
  expect(body.worker).toContain('mnemon_remember')
})

it('reports a failed save and keeps the edited allow list', async () => {
  at({ page: 'settings', query: { group: 'tools' } })
  await mount()
  await click(find('mnemon_remember', '[data-role="worker"] [role="switch"]'))
  // Another writer changes the policy after this page loaded.
  server.roleToolsRevision = 8
  await click(find(zh.save))
  expect(text()).toContain('Tool policy changed')
  expect(find('mnemon_remember', '[data-role="worker"] [role="switch"]').getAttribute('aria-checked')).toBe('true')
  expect(server.roleTools.worker).toEqual(WORKER_DEFAULT)
})
