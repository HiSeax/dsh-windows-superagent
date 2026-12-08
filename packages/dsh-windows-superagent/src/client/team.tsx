/** Team management page: runtime roster, edit/message/remove/tools actions and a small change audit. */
import { useEffect, useState } from 'react'
import type { TeamToolInfo, TeammateRow } from '../app/team.ts'
import { usePoll } from './api.ts'
import { Button, Input, Modal } from './controls.tsx'
import { Field, Fields, SwitchRow } from './settings-kit.tsx'
import { useAction, usePanel } from './provider.tsx'
import { errorText } from './text.ts'
import { Hint, Section } from './widgets.tsx'

type Draft = { name: string; role: string; brief: string; sessionId: string }
const empty = (): Draft => ({ name: '', role: '', brief: '', sessionId: '' })
const draftOf = (member?: TeammateRow): Draft => member
  ? { name: member.name, role: member.role, brief: member.brief ?? '', sessionId: member.sessionId ?? '' }
  : empty()
const stamp = (value: string): string => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

/** Per-member tool matrix: only the preset-inherited globals can be denied; the report tool stays mandatory. */
function ToolsModal({ member, reload, onClose }: { member: TeammateRow; reload: () => Promise<void>; onClose: () => void }) {
  const { t, call, notify } = usePanel()
  const [view, setView] = useState<{ available: TeamToolInfo[]; deny: string[]; mandatory: readonly string[] }>()
  const [deny, setDeny] = useState<string[]>([])
  const [error, setError] = useState<Error>()
  useEffect(() => {
    let active = true
    setView(undefined); setError(undefined)
    call('GET team/:id/tools', { id: member.id }).then(value => {
      if (!active) return
      setView(value); setDeny(value.deny)
    }, failure => { if (active) setError(failure instanceof Error ? failure : new Error(String(failure))) })
    return () => { active = false }
  }, [call, member.id])
  const dirty = view !== undefined && JSON.stringify([...deny].sort()) !== JSON.stringify([...view.deny].sort())
  const saved = useAction(async () => {
    if (!view) return
    await call('PUT team/:id/tools', { id: member.id, body: { deny } })
    notify(t('save'))
    onClose()
  }, { reload })
  const toggle = (name: string, enabled: boolean): void => {
    setDeny(current => {
      const next = enabled ? current.filter(item => item !== name) : [...current, name]
      return [...new Set(next)].sort()
    })
  }
  return <Modal open onClose={onClose} title={t('teamToolsTitle', { name: member.name })} closeLabel={t('cancel')}
    footer={<>
      <Button onClick={() => setDeny([])} disabled={!view || view.deny.length === 0}>{t('teamToolsRestore')}</Button>
      <Button onClick={onClose}>{t('cancel')}</Button>
      <Button variant="primary" disabled={!view || !dirty || saved.busy} onClick={() => void saved.run()}>{t('save')}</Button>
    </>}>
    {error && <Hint>{errorText(error)}</Hint>}
    {!view && !error && <Hint>{t('loading')}</Hint>}
    {view && <>
      <Hint>{t('teamToolsHint')}</Hint>
      {view.mandatory.map(name => <SwitchRow key={name} label={`${name} · ${t('teamToolMandatory')}`} checked disabled onChange={() => {}} />)}
      {view.available.map(tool => <SwitchRow key={tool.name} label={tool.name} hint={tool.description}
        checked={!deny.includes(tool.name)} disabled={saved.busy} onChange={enabled => toggle(tool.name, enabled)} />)}
    </>}
  </Modal>
}

export function TeamPage() {
  const { t, call, openSession, notify } = usePanel()
  const { data, error, reload } = usePoll(() => call('GET team'), [call], 5000)
  const [editing, setEditing] = useState<TeammateRow | null>(null)
  const [creating, setCreating] = useState(false)
  const [messaging, setMessaging] = useState<TeammateRow | null>(null)
  const [removing, setRemoving] = useState<TeammateRow | null>(null)
  const [toolsFor, setToolsFor] = useState<TeammateRow | null>(null)
  const [draft, setDraft] = useState<Draft>(empty)
  const [text, setText] = useState('')
  const [mode, setMode] = useState<'queue' | 'steer'>('queue')
  const [formError, setFormError] = useState('')

  useEffect(() => { if (!creating && editing) setDraft(draftOf(editing)) }, [creating, editing])

  const saved = useAction(async () => {
    if (!editing && !creating) return
    const body = { name: draft.name.trim(), role: draft.role.trim(),
      ...(draft.brief.trim() ? { brief: draft.brief.trim() } : {}),
      ...(creating && draft.sessionId.trim() ? { sessionId: draft.sessionId.trim() } : {}) }
    if (!body.name || !body.role) throw new Error(t('invalidSettings', { fields: [!body.name ? t('teamName') : t('teamRole')].join(', ') }))
    if (editing) await call('PUT team/:id', { id: editing.id, body })
    else await call('POST team', { body })
    setEditing(null); setCreating(false); setDraft(empty())
    notify(t('save'))
  }, { reload })

  const sent = useAction(async () => {
    if (!messaging || !text.trim()) return
    await call('POST team/:id/message', { id: messaging.id, body: { text: text.trim(), mode } })
    setMessaging(null); setText('')
    notify(t('teamMessage'))
  }, { reload })

  const removed = useAction(async () => {
    if (!removing) return
    await call('DELETE team/:id', { id: removing.id })
    setRemoving(null)
    notify(t('teamRemove'))
  }, { reload })

  const members = data?.teammates ?? []
  return <div className="dt-settings-body">
    {error && <Hint>{errorText(error)}</Hint>}
    <Hint>{t('teamHint')}</Hint>
    <Section title={t('settingsGroup.team')} count={members.length}
      action={<Button variant="primary" onClick={() => { setCreating(true); setEditing(null); setDraft(empty()); setFormError('') }}>{t('teamAdd')}</Button>}>
      {members.length === 0 ? <Hint>{t('teamNoMembers')}</Hint> : <table className="dt-table dt-team-table">
        <thead><tr><th>{t('teamName')}</th><th>{t('teamRole')}</th><th>{t('teamState')}</th>
          <th>{t('teamSession')}</th><th>{t('teamTicket')}</th><th>{t('teamUpdated')}</th><th /></tr></thead>
        <tbody>{members.map(member => <tr key={member.id}>
          <td>{member.name}</td><td>{member.role}</td><td>{member.state}</td>
          <td>{member.sessionId ?? '—'}</td><td>{member.ticketTitle ?? member.ticketId ?? '—'}</td>
          <td>{stamp(member.updatedAt)}</td>
          <td>
            <Button size="sm" onClick={() => openSession(member.sessionId ?? '')} disabled={!member.sessionId}>{t('teamOpen')}</Button>
            <Button size="sm" onClick={() => { setEditing(member); setCreating(false); setDraft(draftOf(member)); setFormError('') }}>{t('teamEdit')}</Button>
            <Button size="sm" onClick={() => setToolsFor(member)}>{t('teamTools')}</Button>
            <Button size="sm" onClick={() => { setMessaging(member); setText(''); setMode('queue') }}>{t('teamMessage')}</Button>
            <Button size="sm" variant="outline" onClick={() => setRemoving(member)}>{t('teamRemove')}</Button>
          </td>
        </tr>)}</tbody>
      </table>}
    </Section>
    <Section title={t('teamAudit')} count={data?.audit.length ?? 0}>
      {(data?.audit ?? []).length === 0 ? <Hint>{t('teamNoMembers')}</Hint> : <table className="dt-table dt-audit-table">
        <thead><tr><th>{t('teamUpdated')}</th><th>{t('teamName')}</th><th>{t('teamState')}</th><th>{t('teamRole')}</th></tr></thead>
        <tbody>{(data?.audit ?? []).map((entry, index) => <tr key={`${entry.at}:${index}`}>
          <td>{stamp(entry.at)}</td><td>{entry.name}</td><td>{entry.action}</td><td>{entry.detail ?? ''}</td>
        </tr>)}</tbody>
      </table>}
    </Section>

    <Modal open={creating || editing !== null} onClose={() => { setCreating(false); setEditing(null); setFormError('') }}
      title={creating ? t('teamAdd') : t('teamEdit')} closeLabel={t('cancel')} footer={<>
        <Button onClick={() => { setCreating(false); setEditing(null) }}>{t('cancel')}</Button>
        <Button variant="primary" disabled={saved.busy} onClick={() => { setFormError(''); void saved.run().then(ok => { if (!ok) setFormError(t('save')) }) }}>{t('save')}</Button>
      </>}>
      <Fields disabled={saved.busy}>
        <Field label={t('teamName')}><Input value={draft.name} maxLength={40} onChange={event => setDraft({ ...draft, name: event.target.value })} /></Field>
        <Field label={t('teamRole')}><Input value={draft.role} maxLength={200} onChange={event => setDraft({ ...draft, role: event.target.value })} /></Field>
        <Field label={t('teamBrief')}><textarea className="dt-textarea" rows={3} maxLength={4000} value={draft.brief}
          onChange={event => setDraft({ ...draft, brief: event.target.value })} /></Field>
        {creating && <Field label={t('teamSession')} note={t('teamHint')}><Input value={draft.sessionId} maxLength={200}
          onChange={event => setDraft({ ...draft, sessionId: event.target.value })} /></Field>}
        {formError && <Hint>{formError}</Hint>}
      </Fields>
    </Modal>

    <Modal open={messaging !== null} onClose={() => setMessaging(null)} title={t('teamMessage')} closeLabel={t('cancel')}
      footer={<><Button onClick={() => setMessaging(null)}>{t('cancel')}</Button>
        <Button variant="primary" disabled={sent.busy || !text.trim()} onClick={() => void sent.run()}>{t('send')}</Button></>}>
      <Fields disabled={sent.busy}>
        <Field label={t('teamMessageText')}><textarea className="dt-textarea" rows={5} maxLength={20000} value={text}
          onChange={event => setText(event.target.value)} /></Field>
        <Field label={t('teamMode')}><select className="dt-select" value={mode} onChange={event => setMode(event.target.value as 'queue' | 'steer')}>
          <option value="queue">{t('teamQueue')}</option><option value="steer">{t('teamSteer')}</option>
        </select></Field>
      </Fields>
    </Modal>

    <Modal open={removing !== null} onClose={() => setRemoving(null)} title={t('teamRemove')} closeLabel={t('cancel')}
      footer={<><Button onClick={() => setRemoving(null)}>{t('cancel')}</Button>
        <Button variant="outline" disabled={removed.busy} onClick={() => void removed.run()}>{t('confirm')}</Button></>}>
      <Hint>{t('teamRemoveConfirm')}</Hint>
      {removing && <p>{removing.name} · {removing.sessionId ?? '—'}</p>}
    </Modal>

    {toolsFor && <ToolsModal member={toolsFor} reload={reload} onClose={() => setToolsFor(null)} />}
  </div>
}
