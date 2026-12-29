/**
 * What Compass knows about the member: a document it writes with each weekly review and reads before every answer. The
 * member can change it, clear it, and for All accounts start from what it knows for one of them.
 *
 *   - Nothing can be changed before it was read: writing over notes that did not load would lose them.
 *   - What did not save stays in the box, and so does what is being typed when the member looks at something else first.
 *   - Compass may write in the notes meanwhile (a refinement confirmed in the chat, a weekly review). A box in which nothing was
 *     typed yet closes then; over words that were typed it is said, because Save puts them in the place of what is there now.
 */
import { useMemo, useState } from 'react'
import Waiting from '../../board/Waiting'
import { dateWord } from '../../../../lib/journal-2-0'
import useCompassOff from '../../hooks/useCompassOff'
import useJ2Accounts from '../../hooks/useJ2Accounts'
import useJ2TraderProfile from '../../hooks/useJ2TraderProfile'
import useOutliving from '../../hooks/useOutliving'
import { renderMarkdown } from '../../lib/coachMarkdown'
import ConfirmModal from '../ConfirmModal'
import LoadFailed, { SaveFailed } from '../LoadFailed'
import { CancelButton, ChoiceField, FormWindow, MainButton } from '../formParts'
import f from '../formParts.module.css'
import w from '../CoachWriting.module.css'
import CompassOff from './CompassOff'
import More from './More'
import c from './compass.module.css'

/** The stored text is a document: its own title ("# Trader Profile") and its "Last updated" line are not the words. */
function readProfile(md) {
  let updated = null
  const words = String(md || '').split('\n').filter((line) => {
    const at = /^[*_\s]*last updated:?\s*(\d{4}-\d{2}-\d{2})?/i.exec(line)
    if (at) updated = at[1] || updated
    return !at && !/^\s*#\s+(the )?trader profile\s*$/i.test(line)
  }).join('\n').trim()
  return { words, updated }
}

/** For All accounts: take what Compass knows for one account. `save(text)` writes it here. */
function StartFrom({ accounts, has, save, onClose }) {
  const [id, setId] = useState(accounts[0].id)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const go = async () => {
    setBusy(true)
    setProblem('')
    try {
      const r = await fetch(`/api/j2/accounts/${id}/coach/profile`, { credentials: 'include' })
      if (!r.ok) throw new Error(`${r.status}`)
      const { profile } = await r.json()
      if (profile) { await save(profile); onClose(); return }
      setProblem('Compass has no notes for this account yet.')
    } catch {
      setProblem('The notes could not be copied. Nothing was changed: try again.')
    }
    setBusy(false)
  }
  return (
    <FormWindow title="Start from an account" onClose={onClose} width={420} problem={problem}
      foot={<><CancelButton onClick={onClose} /><MainButton disabled={busy} onClick={go}>{busy ? 'Copying…' : 'Copy the notes'}</MainButton></>}>
      <ChoiceField label="Account" value={id} options={accounts.map((a) => ({ value: a.id, label: a.name }))} onChange={(v) => { setId(v); setProblem('') }} />
      <p className={f.facts}>{has ? 'They take the place of what is written here now.' : 'What Compass knows for this account is copied here.'}</p>
    </FormWindow>
  )
}

// draft: the words being changed, or null; from: the notes as they were when that began
const IDLE = Object.freeze({ draft: null, from: '', saving: false, failed: null })
const typing = (was) => (was.draft !== null || was.saving ? was : IDLE)

export default function KnowsYou({ accountId }) {
  const { profile, isLoading, error, refresh, save } = useJ2TraderProfile(accountId)
  const { accounts } = useJ2Accounts()
  const { off, openSettings } = useCompassOff(accountId)
  const [{ draft, from, saving, failed }, setWork] = useOutliving(`profile:${accountId ?? 'all'}`, IDLE, typing)
  const [pressed, setPressed] = useState(false)   // it was opened here just now: the box takes the focus
  const [open, setOpen] = useState(null)          // 'clear' | 'from'
  const changed = draft !== null && !saving && profile !== from && profile !== draft      // by Compass, or on another device
  const editing = draft !== null && !(changed && draft === from)
  const read = !isLoading && !error
  const sources = useMemo(() => (accountId === null ? accounts.filter((a) => a.compassEnabled !== false) : []), [accountId, accounts])

  const items = useMemo(() => (!read || editing ? [] : [
    profile && { label: 'Change what it says', icon: 'edit', run: () => { setPressed(true); setWork({ ...IDLE, draft: profile, from: profile }) } },
    sources.length > 0 && { label: 'Start from an account', icon: 'copy', run: () => setOpen('from') },
    profile && { label: 'Clear it', icon: 'trash', danger: true, line: true, run: () => setOpen('clear') },
  ].filter(Boolean)), [read, editing, profile, sources, setWork])

  if (isLoading && !profile) return <Waiting kind="list" />
  if (error && !profile) return <LoadFailed what="what Compass knows about you" error={error} onRetry={refresh} />

  const put = async (text, sentence) => {
    setWork((was) => ({ ...was, saving: true, failed: null }))
    try { await save(text); setWork(IDLE) } catch { setWork((was) => ({ ...was, saving: false, failed: sentence })) }
  }
  const { words, updated } = readProfile(profile)
  if (editing) {
    return (
      <div className={c.reads}>
        <textarea aria-label="What Compass knows about you" className={c.edit} value={draft} autoFocus={pressed} readOnly={saving}
          onChange={(e) => { const words = e.target.value; setWork((was) => ({ ...was, draft: words })) }} />
        {changed && <p className={c.note} role="status">These notes were changed while you were writing. Save puts yours in their place, Cancel shows them.</p>}
        {failed && <SaveFailed message={failed} />}
        <div className={c.btns}>
          <button type="button" className={w.act} disabled={saving} onClick={() => setWork(IDLE)}>Cancel</button>
          <button type="button" className={w.act} data-main="" disabled={saving}
            onClick={() => put(draft, 'This could not be saved. Your words are still here: try again.')}>{saving ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    )
  }
  if (off && !words) return <CompassOff openSettings={openSettings} />
  return (
    <div className={c.reads} style={words ? undefined : { height: '100%' }}>
      {words
        ? <div className={w.body}>{renderMarkdown(words)}</div>
        : (
          <div className={c.none}>
            <p>Compass has no notes on you yet. It starts them with your first weekly review.</p>
            <button type="button" className={w.act} onClick={() => { setPressed(true); setWork({ ...IDLE, draft: '' }) }}>Write them yourself</button>
          </div>
        )}
      <LoadFailed what="what Compass knows about you" error={error} onRetry={refresh} stale />
      {failed && <SaveFailed message={failed} />}
      {(updated || items.length > 0) && <div className={c.foot}><span>{updated ? `Updated ${dateWord(updated)}` : ''}</span><More items={items} label="Options for what Compass knows" /></div>}
      {open === 'clear' && (
        <ConfirmModal
          title="Clear what Compass knows about you?" body={off ? 'Its notes go for good.' : 'Its notes go for good. It starts new ones with your next weekly review.'} confirmLabel="Clear the notes"
          onConfirm={() => put('', 'The notes could not be cleared. Try again.')} onClose={() => setOpen(null)}
        />
      )}
      {open === 'from' && <StartFrom accounts={sources} has={!!profile} save={save} onClose={() => setOpen(null)} />}
    </div>
  )
}
