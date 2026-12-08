/** Role tool settings: the orchestrator and worker allow lists, with the catalog's source and write markers. */
import { useEffect, useState } from 'react'
import type { ApiResponse } from '../app/api.ts'
import { usePoll } from './api.ts'
import { Button, Switch, Tag } from './controls.tsx'
import { useAction, usePanel } from './provider.tsx'
import { errorText } from './text.ts'
import { Hint, LoadState, Section } from './widgets.tsx'

type Role = 'orchestrator' | 'worker'
type RoleToolsView = ApiResponse<'GET orchestrator/tools'>
type RoleToolsCatalog = ApiResponse<'GET orchestrator/tools/catalog'>
type ToolInfo = RoleToolsCatalog['tools'][number]
type Draft = { orchestrator: string[]; worker: string[]; wake: boolean }

const sorted = (values: readonly string[]): string[] => [...values].sort()
const sameSet = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && JSON.stringify(sorted(left)) === JSON.stringify(sorted(right))
/** Build the rows for a role: the catalog first, then any configured name the catalog omitted this time. */
function namesFor(role: Role, catalog: RoleToolsCatalog | undefined, view: RoleToolsView | undefined,
  mandatory: ReadonlySet<string>): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  const add = (name: string): void => {
    if (mandatory.has(name) || seen.has(name)) return
    seen.add(name)
    names.push(name)
  }
  for (const tool of catalog?.tools ?? []) add(tool.name)
  for (const name of view?.[role] ?? []) add(name)
  return names
}

export function ToolsPage() {
  const { t, call, notify } = usePanel()
  const { data: view, error, reload } = usePoll(() => call('GET orchestrator/tools'), [call], 5000)
  const { data: catalog, error: catalogError } = usePoll(() => call('GET orchestrator/tools/catalog'), [call], 30000)
  const [draft, setDraft] = useState<Draft>()
  const mandatory = new Set([...(view?.mandatory ?? []), ...(catalog?.mandatory ?? [])])
  const saved = useAction(async () => {
    if (!view || !draft) return
    const allow = (names: string[]): string[] => names.filter(name => !mandatory.has(name))
    await call('PUT orchestrator/tools', { body: { orchestrator: allow(draft.orchestrator), worker: allow(draft.worker),
      wakeOnTeammateReport: draft.wake, revision: view.revision } })
    notify(t('saved'))
  }, { reload })
  // The GET response is authoritative: a poll or a save replaces the draft, while an unchanged poll leaves it alone.
  useEffect(() => {
    if (!view) return
    setDraft({ orchestrator: view.orchestrator.filter(name => !view.mandatory.includes(name)),
      worker: view.worker.filter(name => !view.mandatory.includes(name)), wake: view.wakeOnTeammateReport })
  }, [view])
  if (!view && !error) return <LoadState loading />
  const tools = new Map((catalog?.tools ?? []).map(tool => [tool.name, tool]))
  const dirty = view !== undefined && draft !== undefined
    && (!sameSet(draft.orchestrator, view.orchestrator) || !sameSet(draft.worker, view.worker)
      || draft.wake !== view.wakeOnTeammateReport)
  const toggle = (role: Role, name: string, enabled: boolean): void => {
    if (!draft || mandatory.has(name)) return
    setDraft(current => {
      if (!current) return current
      const next = new Set(current[role])
      if (enabled) next.add(name)
      else next.delete(name)
      return { ...current, [role]: [...next].filter(item => !mandatory.has(item)) }
    })
  }
  const restore = (): void => {
    if (!view) return
    setDraft({ orchestrator: [...view.defaults.orchestrator], worker: [...view.defaults.worker], wake: true })
  }
  const column = (role: Role, title: string) => <div data-role={role}>
    <Section title={title} count={draft?.[role].length ?? view?.[role].length ?? 0} hint={t('roleToolsColumnHint')}>
      {namesFor(role, catalog, view, mandatory).map(name => {
        const tool = tools.get(name)
        const isDefault = (tool?.defaultFor.includes(role) ?? false) || (view?.defaults[role].includes(name) ?? false)
        return <div className="dt-switch-row" data-tool={name} key={name}>
          <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div className="dt-field-head">
              <code className="dt-code">{name}</code>
              {tool ? <Tag tone="outline">{t(`roleTools.source.${tool.source}`)}</Tag> : <Tag tone="quiet">{t('roleToolsKept')}</Tag>}
              {isDefault && <Tag tone="quiet">{t('roleToolsDefault')}</Tag>}
              {tool?.write === true && <Tag tone="warning">{t('roleToolsWrite')}</Tag>}
            </div>
            {tool?.description && <small>{tool.description}</small>}
          </div>
          <Switch checked={draft?.[role].includes(name) ?? view?.[role].includes(name) ?? false} disabled={saved.busy} label={name}
            onChange={enabled => toggle(role, name, enabled)} />
        </div>
      })}
    </Section>
  </div>
  return <div className="dt-role-tools">
    <Hint>{t('roleToolsIntro')}</Hint>
    <div className="dt-switch-row" data-setting="wake-on-teammate-report">
      <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
        <strong>{t('roleToolsWakeTitle')}</strong>
        <small>{t('roleToolsWakeHint')}</small>
      </div>
      <Switch checked={draft?.wake ?? view?.wakeOnTeammateReport ?? true} disabled={saved.busy}
        label={t('roleToolsWakeTitle')}
        onChange={wake => setDraft(current => current ? { ...current, wake } : current)} />
    </div>
    <div role="note" style={{ borderLeft: '3px solid var(--dsw-alias-border-l3)', padding: '8px 12px',
      background: 'var(--dsw-alias-bg-l2)', borderRadius: 4 }}>
      <strong>{t('roleToolsWritePolicyTitle')}</strong>
      <p className="dt-hint">{t('roleToolsWritePolicy')}</p>
    </div>
    {error && <LoadState error={error} loading={false} />}
    {catalogError && <Hint>{t('roleToolsCatalogError', { error: errorText(catalogError) })}</Hint>}
    {mandatory.size > 0 && <Section title={t('roleToolsMandatory')} count={mandatory.size} hint={t('roleToolsMandatoryHint')}>
      {[...mandatory].map(name => <div className="dt-switch-row" data-mandatory={name} key={name}>
        <div className="dt-field-head"><code className="dt-code">{name}</code><Tag tone="quiet">{t('roleToolsMandatory')}</Tag></div>
        <Switch checked disabled label={name} onChange={() => {}} />
      </div>)}
    </Section>}
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 24 }}>
      {column('orchestrator', t('roleToolsOrchestrator'))}
      {column('worker', t('roleToolsWorker'))}
    </div>
    <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
      <Button onClick={restore} disabled={!view || saved.busy}>{t('roleToolsRestore')}</Button>
      <Button variant="primary" onClick={() => void saved.run()} disabled={!dirty || saved.busy}>{t('save')}</Button>
    </div>
  </div>
}
