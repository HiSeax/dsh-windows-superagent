// @vitest-environment jsdom
// The runtime team settings page.
import { zh } from '../src/client/locales.ts'
import { expect, it } from 'vitest'
import { usePanel, at, mount, settle, all, find, click, type, text, field } from './fixtures/panel.tsx'
import { server } from './fixtures/panel-server.ts'

usePanel()

it('renders the runtime roster in the Team settings group', async () => {
  at({ page: 'settings', query: { group: 'team' } })
  await mount()
  expect(server.requests.some(request => request.method === 'GET' && request.path === 'team')).toBe(true)
  expect(text()).toContain('审计员')
  expect(text()).toContain('只读审计')
  expect(text()).toContain('teammate-1')
  expect(all('table.dt-table').length).toBeGreaterThan(0)
})

it('edits a member, saves the change and reads it back', async () => {
  at({ page: 'settings', query: { group: 'team' } })
  await mount()
  await click(find(zh.teamEdit))
  await type(field<HTMLInputElement>(zh.teamRole), '审计与复核')
  await click(find(zh.save))
  const saved = server.requests.find(request => request.method === 'PUT' && request.path === 'team/t-1')
  expect(saved?.body).toMatchObject({ role: '审计与复核' })
  expect(text()).toContain('审计与复核')
  expect(server.requests.some(request => request.method === 'GET' && request.path === 'team')).toBe(true)
})

it('adds, messages and removes a member, recording each change in the audit', async () => {
  at({ page: 'settings', query: { group: 'team' } })
  await mount()
  await click(find(zh.teamAdd))
  await type(field<HTMLInputElement>(zh.teamName), '二审员')
  await type(field<HTMLInputElement>(zh.teamRole), '架构二审')
  await click(find(zh.save))
  expect(server.requests.some(request => request.method === 'POST' && request.path === 'team'
    && (request.body as { name?: string })?.name === '二审员')).toBe(true)
  expect(text()).toContain('二审员')

  await click(all('button').filter(button => button.textContent === zh.teamMessage)[1]!)
  await type(field<HTMLTextAreaElement>(zh.teamMessageText), '请复核成员面板')
  await click(find(zh.send))
  expect(server.requests.some(request => request.method === 'POST' && request.path.startsWith('team/')
    && request.path.endsWith('/message'))).toBe(true)

  const removeButtons = all('button').filter(button => button.textContent === zh.teamRemove)
  await click(removeButtons[1]!)
  await click(find(zh.confirm))
  expect(server.requests.some(request => request.method === 'DELETE' && request.path.startsWith('team/'))).toBe(true)
  await settle()
  const audit = server.requests.filter(request => request.method === 'GET' && request.path === 'team')
  expect(audit.length).toBeGreaterThan(1)
  expect(text()).toContain('add')
  expect(text()).toContain('message')
})

it('opens the member session from the page', async () => {
  at({ page: 'settings', query: { group: 'team' } })
  await mount()
  await click(find(zh.teamOpen))
  expect(server.opened).toContain('teammate-1')
})

it('masks a member tool, reads it back, restores the preset default, and keeps the report tool mandatory', async () => {
  at({ page: 'settings', query: { group: 'team' } })
  await mount()
  await click(find(zh.teamTools))
  expect(server.requests.some(request => request.method === 'GET' && request.path === 'team/t-1/tools')).toBe(true)
  // The report tool is shown as a locked, required row; it is not one of the switchable preset tools.
  const mandatory = find('orchestrator_team_report · ' + zh.teamToolMandatory, '[role="switch"]')
  expect(mandatory.getAttribute('aria-checked')).toBe('true')
  expect((mandatory as HTMLButtonElement).disabled).toBe(true)
  // Toggle pwsh off and save the deny mask.
  await click(find('pwsh', '[role="switch"]'))
  await click(find(zh.save))
  const save = server.requests.find(request => request.method === 'PUT' && request.path === 'team/t-1/tools')
  expect(save?.body).toEqual({ deny: ['pwsh'] })
  expect(text()).toContain('tools: deny pwsh')
  // Reopen: the saved state is read back from the server.
  await click(find(zh.teamTools))
  expect(find('pwsh', '[role="switch"]').getAttribute('aria-checked')).toBe('false')
  // Restore default submits an empty deny list.
  await click(find(zh.teamToolsRestore))
  await click(find(zh.save))
  const restored = server.requests.filter(request => request.method === 'PUT' && request.path === 'team/t-1/tools').at(-1)
  expect(restored?.body).toEqual({ deny: [] })
})
