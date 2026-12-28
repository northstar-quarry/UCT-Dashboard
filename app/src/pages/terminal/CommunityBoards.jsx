// "Boards members shared": the list, sharing the board on screen, where each of the member's own stands, and (an admin) the review.
// The store, the review, the reports and the limits are the Screener gallery's (communityApi.js); the shape is sharedBoard.js.
// Mounted only while its window is open, so its one read happens then. Nothing here is ever posted without the member's press.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import Input from '../../components/ui/Input'
import Select from '../../components/ui/Select'
import { REPORT_REASONS, adminAct, countUse, listCommunity, publishLayout, reportLayout, toReview, unpublishLayout } from '../screener/focus/board/communityApi'
import { NAME_MAX, SHARED_VERSION, sharedWords, toShared } from './sharedBoard'
import { toolGroups } from './panels/toolsModel'
import { newTable, parseTableId, readDraft, tableOf } from './panels/buildTableModel'
import useSavedScreens from '../screener/hooks/useSavedScreens'
import styles from './CommunityBoards.module.css'

const STATUS = { pending: 'Waiting for UCT to look at it', approved: 'Shared', declined: 'Not approved' }
const used = (n) => (n > 0 ? `opened ${n} ${n === 1 ? 'time' : 'times'}` : 'new')
const boardsOf = (v) => (Array.isArray(v) ? v.filter((i) => typeof i?.id === 'string' && i.layout?.v === SHARED_VERSION) : [])

export default function CommunityBoards({ layout, auth = null, name: suggested = '', onOpen }) {
  const uid = useId()
  const [got, setGot] = useState({ state: 'loading' })
  const [said, setSaid] = useState(null)              // { text, bad }
  const [busy, setBusy] = useState(false)
  const [sharing, setSharing] = useState(false)
  const [name, setName] = useState(() => String(suggested || '').slice(0, NAME_MAX))
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const names = useMemo(() => new Map(toolGroups({}).flatMap((g) => g.tools).map((t) => [t.code, t.name])), [])
  const words = (board) => sharedWords(board, (c) => names.get(c) || c)
  // A TABLE panel's table as it is on screen: what is not saved yet first, then the saved one.
  const { saved, loaded } = useSavedScreens()
  const mine = useMemo(() => toShared(layout, (p) => {
    const id = parseTableId(p.args?.[0])
    const rec = id ? (saved || []).find((s) => Number(s.id) === id) : null
    return readDraft(id) || (id ? rec && tableOf(rec.spec) : newTable())
  }), [layout, saved])
  const tablePanel = mine?.panels.find((p) => p.code === 'TABLE')

  const load = useCallback(async () => {
    const out = await listCommunity({ kind: 'terminal' })
    if (!alive.current) return
    setGot(out.ok ? { state: 'ok', items: boardsOf(out.data.items), mine: boardsOf(out.data.mine), queue: boardsOf(out.data.queue) } : { state: 'error', error: out.error })
  }, [])
  useEffect(() => { load() }, [load])

  const act = async (run, done) => {
    setBusy(true)
    const out = await run()
    if (!alive.current) return false
    setBusy(false)
    setSaid(out.ok ? { text: done } : { text: out.error, bad: true })
    if (out.ok) load()
    return out.ok
  }
  const share = async (e) => {
    e.preventDefault()
    if (!name.trim() || !mine) return
    if (await act(() => publishLayout(name.trim(), mine), `“${name.trim()}” was sent. UCT looks at it before other members see it.`)) setSharing(false)
  }
  const open = (item) => { if (onOpen?.(item) && !item.mine) countUse(item.id) }
  const btn = (label, onClick, testid) => <button type="button" className={styles.btn} disabled={busy} onClick={onClick} data-testid={testid}>{label}</button>
  const row = (item, sub, actions) => (
    <li key={item.id} className={styles.row} data-testid={`terminal-community-${item.id}`}>
      <div className={styles.text}><strong>{item.name}</strong><span>{words(item.layout)}</span><small>{sub}</small></div>
      <div className={styles.actions}>{actions}</div>
    </li>
  )
  const section = (title, rows) => (rows.length ? <section aria-label={title}><h3 className={styles.head}>{title}</h3><ul className={styles.list}>{rows}</ul></section> : null)
  const others = (got.items || []).filter((i) => !i.mine)
  const review = (got.queue || []).filter((i) => toReview([i]))
  return (
    <div className={styles.wrap} data-testid="terminal-community">
      {sharing ? (
        <form className={styles.share} onSubmit={share} data-testid="terminal-community-form">
          <p className={styles.note}>
            What other members get: {words(mine)}, how they are arranged, and each one&apos;s settings, columns and filters. Your stocks,
            watchlists, positions and notes are never sent.
            {tablePanel && (tablePanel.table
              ? ' Your table goes with its columns, its order and its conditions; a list of your own stocks is replaced by every stock UCT follows.'
              : loaded ? ' Your table is not sent: one with grouped rules, a ranking or a saved scan in it stays yours.' : ' Your table is still being read.')}
          </p>
          <label htmlFor={`${uid}-name`}>Name for this board</label>
          <div className={styles.actions}>
            <Input id={`${uid}-name`} className={styles.field} value={name} maxLength={NAME_MAX} autoComplete="off" onChange={(e) => setName(e.target.value)} data-testid="terminal-community-name" />
            <button type="submit" className={styles.btn} disabled={busy || !name.trim()} data-testid="terminal-community-send">Share it</button>
            {btn('Cancel', () => setSharing(false))}
          </div>
        </form>
      ) : mine && <div>{btn('Share the board on screen', () => { setSaid(null); setSharing(true) }, 'terminal-community-share')}</div>}
      {said && <p className={said.bad ? styles.bad : styles.note} role={said.bad ? 'alert' : 'status'}>{said.text}</p>}
      {got.state === 'loading' && <p className={styles.note} role="status">Loading shared boards.</p>}
      {got.state === 'error' && <p className={styles.bad} role="alert">{got.error} {btn('Try again', () => { setGot({ state: 'loading' }); load() })}</p>}
      {got.state === 'ok' && (
        <>
          {auth?.user?.role === 'admin' && section('For you to review', review.map((i) => row(i, i.status === 'pending' ? `by ${i.author}` : `by ${i.author}, reported ${i.reports} ${i.reports === 1 ? 'time' : 'times'}`, (
            <>
              {btn('Look at it', () => onOpen?.(i))}
              {i.status === 'pending' ? btn('Approve', () => act(() => adminAct(i.id, 'approve'), `“${i.name}” is shared with members.`), 'terminal-community-approve') : btn('Keep it', () => act(() => adminAct(i.id, 'dismiss'), `“${i.name}” stays shared.`))}
              {i.status === 'pending' ? btn('Decline', () => act(() => adminAct(i.id, 'decline'), `“${i.name}” was declined.`)) : btn('Hide', () => act(() => adminAct(i.id, 'hide'), `“${i.name}” is hidden.`))}
            </>
          ))))}
          {section('Shared by you', (got.mine || []).map((i) => row(i, i.hidden ? 'Hidden by UCT' : i.status === 'approved' ? `Shared, ${used(i.uses)}` : STATUS[i.status] || i.status,
            btn('Stop sharing', () => act(() => unpublishLayout(i.id), `“${i.name}” is no longer shared.`)))))}
          {section('Shared by members', others.map((i) => row(i, `by ${i.author}, ${used(i.uses)}`, (
            <>
              <button type="button" className={styles.btn} onClick={() => open(i)} data-testid="terminal-community-open">Open</button>
              {i.reported ? <small>Reported</small> : (
                <Select className={styles.report} value="" aria-label={`Report ${i.name}`} disabled={busy}
                  options={[{ value: '', label: 'Report' }, ...REPORT_REASONS.map(([value, label]) => ({ value, label }))]}
                  onChange={(e) => { if (e.target.value) act(() => reportLayout(i.id, e.target.value), 'Reported. Thank you.') }} />
              )}
            </>
          ))))}
          {!others.length && <p className={styles.note} data-testid="terminal-community-empty">No one else has shared a board yet. Yours could be the first.</p>}
        </>
      )}
    </div>
  )
}
