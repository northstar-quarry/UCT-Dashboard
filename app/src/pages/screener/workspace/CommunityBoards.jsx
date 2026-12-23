// "Community boards": what members have shared, and sharing one's own. Loaded on the first press of either
// (useCommunity.jsx). Using one makes a copy of it, as a new board. The gallery also holds the scan board's older
// layouts, which open here as boards; one made on a phone is offered on a phone only (sharedBoard.js).
//
// A shared board carries no screen, filter or stock, so the list on it opens on the screens of whoever uses it.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Sheet from '../../../components/mobile/Sheet'
import Input from '../../../components/ui/Input'
import UIcon from '../../../components/ui/UIcon'
import { REPORT_REASONS, adminAct, countUse, listCommunity, publishLayout, reportLayout, unpublishLayout } from '../focus/board/communityApi'
import css from './Community.module.css'
import { COLS, MAX_BOARDS, MAX_NAME, ROWS } from './boardModel'
import { fromShared, toShared } from './sharedBoard'
import { PHONE_TYPES, TYPES, typeMeta, typeName } from './widgetTypes'

const pct = (n, of) => `${(n / of) * 100}%`
const times = n => (n === 1 ? 'Used once' : n ? `Used ${n} times` : 'Not used yet')
const STATUS = { pending: 'Waiting for review', declined: 'Not approved' }
// Every widget by name, tabs with the widget that holds them; two of a kind are counted.
const said = widgets => {
  const names = widgets.flatMap(w => [w, ...(w.wtabs || [])]).map(w => typeName(w.type))
  return [...new Set(names)].map(n => { const many = names.filter(x => x === n).length; return many > 1 ? `${n} × ${many}` : n }).join(', ')
}

// A board drawn small: its own grid, each widget a box with its icon (in the widget's own colour, where it has one). A
// phone's is its strip of widgets. The words beside it say the same, so it is not read out.
function Picture({ layout }) {
  const phone = layout.for === 'phone'
  const widgets = fromShared(layout, { types: phone ? PHONE_TYPES : TYPES, phone }) || []
  return (
    <div className={css.picture} data-phone={phone || undefined} aria-hidden="true">
      {widgets.map((w, i) => (
        <span key={i} style={phone ? undefined : { left: pct(w.x, COLS), top: pct(w.y, ROWS), width: pct(w.w, COLS), height: pct(w.h, ROWS) }}>
          <i style={w.opts?.ownLook && w.opts.settings?.bg ? { background: w.opts.settings.bg } : undefined}><UIcon name={typeMeta(w.type).icon} size={phone ? 12 : 14} gold={false} />{phone && typeName(w.type)}</i>
        </span>
      ))}
    </div>
  )
}

function Card({ item, line, here, phone, children }) {
  const made = item.layout.for
  return (
    <li className={css.card}>
      <Picture layout={item.layout} />
      <h4>{item.name}</h4>
      <p>{line}</p>
      <p className={css.names}>{here ? `${phone && made !== 'phone' ? 'On a phone: ' : ''}${said(here)}` : made === 'phone' ? 'Made on a phone, for phones.' : phone ? 'Made for a wider screen.' : 'This board cannot be opened here.'}</p>
      <div className={css.acts}>{children}</div>
    </li>
  )
}

// A press that asks to be pressed again: what it does cannot be taken back.
function Sure({ words, sure, ...rest }) {
  const [asked, setAsked] = useState(false)
  return <button type="button" {...rest} onBlur={() => setAsked(false)} onClick={asked ? rest.onClick : () => setAsked(true)}>{asked ? sure : words}</button>
}

function Report({ item, busy, onReport }) {
  const [asking, setAsking] = useState(false)
  if (item.reported) return <span className={css.done}>Reported</span>
  if (!asking) return <button type="button" className={css.link} onClick={() => setAsking(true)}>Report</button>
  return (
    <div className={css.why} role="group" aria-label={`Report ${item.name}`}>
      {REPORT_REASONS.map(([key, label], i) => <button key={key} type="button" autoFocus={i === 0} disabled={busy} onClick={() => onReport(key)}>{label}</button>)}
      <button type="button" className={css.link} onClick={() => setAsking(false)}>Cancel</button>
    </div>
  )
}

function Share({ board, phone, eachOwn, onShared, onBack }) {
  const [name, setName] = useState(board.name)
  const [state, setState] = useState({ busy: false, problem: null })
  const layout = useMemo(() => toShared(board, { phone, eachOwn }), [board, phone, eachOwn])
  const send = async e => {
    e.preventDefault()
    if (!name.trim() || state.busy) return
    setState({ busy: true, problem: null })
    const out = await publishLayout(name.trim(), layout)
    if (out.ok) onShared(name.trim())
    else setState({ busy: false, problem: out.error })
  }
  return (
    <form className={css.share} onSubmit={send}>
      <Picture layout={layout} />
      <div>
        <label>Name<Input value={name} maxLength={MAX_NAME} autoFocus onChange={e => setName(e.target.value)} /></label>
        <dl>
          <dt>Shared</dt><dd>The widgets and where they sit, how rows look, the columns and figures you chose, and colors.</dd>
          <dt>Not shared</dt><dd>Your screens and filters, the stocks on them, and any name you gave a widget.</dd>
        </dl>
        <p>It goes out under your display name, once it has been reviewed.</p>
        {state.problem && <p role="alert" className={css.problem}>{state.problem}</p>}
        <div className={css.acts}>
          <button type="submit" className={css.main} disabled={!name.trim() || state.busy}>{state.busy ? 'Sharing…' : 'Share'}</button>
          <button type="button" className={css.quiet} onClick={onBack}>See community boards</button>
        </div>
      </div>
    </form>
  )
}

/** `view`: 'browse' | 'share' | null (closed). `onUse({ name, widgets })` answers whether the board was added. */
export default function CommunityBoards({ view, setView, board, full, phone, eachOwn, isAdmin, onUse, onQueue }) {
  const [state, setState] = useState({ loading: true, error: null, items: [], mine: [], queue: [] })
  const [busy, setBusy] = useState(null)
  const [note, setNote] = useState(null)
  const alive = useRef(true), body = useRef(null)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const close = () => { setView(null); setNote(null) }
  const here = useCallback(item => fromShared(item.layout, { types: phone ? PHONE_TYPES : TYPES, phone }), [phone])

  const load = useCallback(async () => {
    const out = await listCommunity({ boards: true })
    if (!alive.current) return
    if (!out.ok) { setState(s => ({ ...s, loading: false, error: out.error })); return }
    const list = v => (Array.isArray(v) ? v.filter(i => i && typeof i.id === 'string' && Array.isArray(i.layout?.widgets)) : [])
    setState({ loading: false, error: null, items: list(out.data.items), mine: list(out.data.mine), queue: list(out.data.queue) })
    onQueue?.(list(out.data.queue))
  }, [onQueue])
  // eslint-disable-next-line react-hooks/set-state-in-effect -- read each time the list is opened
  useEffect(() => { if (view === 'browse') load() }, [view, load])
  // The button that was pressed can be gone when the answer comes; the keyboard stays in the window.
  useEffect(() => { if (view && document.activeElement === document.body) body.current?.focus() })

  const use = item => {
    if (full) { setNote(`You have ${MAX_BOARDS} boards, the most there can be. Delete one to add another.`); return }
    if (!onUse({ name: item.name, widgets: here(item) })) { setNote('That board could not be added.'); return }
    if (!item.mine) countUse(item.id) // a count for its author; nothing here waits for it
    close()
  }
  const act = async (item, run, done) => {
    setBusy(item.id)
    const out = await run()
    if (!alive.current) return
    setBusy(null)
    setNote(out.ok ? done : out.error)
    if (out.ok) load()
  }
  const admin = (item, action, label, done, main = false) => (
    <button key={action} type="button" className={main ? css.main : css.quiet} disabled={busy === item.id} onClick={() => act(item, () => adminAct(item.id, action), `${done} “${item.name}”.`)}>{label}</button>
  )
  const takeIt = item => here(item) && <button type="button" className={css.quiet} onClick={() => use(item)}>Use this board</button>
  const { loading, error, items, mine, queue } = state
  const others = items.filter(i => !i.mine && here(i))
  const waiting = i => (i.hidden ? 'Hidden' : i.status === 'pending' ? 'Waiting for review' : `${i.reports} ${i.reports === 1 ? 'report' : 'reports'}`)

  return (
    <Sheet open={!!view} onClose={close} variant="auto" maxWidth={view === 'share' ? 620 : 900} title={view === 'share' ? 'Share this board' : 'Community boards'}
      ariaLabel={view === 'share' ? 'Share this board' : 'Community boards'}>
      <div ref={body} tabIndex={-1} className={css.in}>
        {view === 'share' && (
          <Share key={board.id} board={board} phone={phone} eachOwn={eachOwn} onBack={() => setView('browse')}
            onShared={name => { setNote(`Shared “${name}”. It is listed once it has been reviewed.`); setView('browse') }} />
        )}
        {view === 'browse' && <>
          <div className={css.top}>
            <p role="status">{note || 'Boards other members made. Using one adds a copy to yours, and its lists open on your own screens.'}</p>
            <button type="button" className={css.quiet} disabled={!board.widgets.length} onClick={() => { setNote(null); setView('share') }}>Share this board</button>
          </div>
          {loading ? <p className={css.empty}>Loading…</p> : error ? (
            <div className={css.empty} role="alert">{error} <button type="button" className={css.link} onClick={load}>Try again</button></div>
          ) : <>
            {isAdmin && queue.length > 0 && (
              <section aria-label="For review">
                <h3>For review</h3>
                <ul>{queue.map(i => (
                  <Card key={i.id} item={i} here={here(i)} phone={phone} line={`by ${i.author} · ${waiting(i)}`}>
                    {i.hidden ? admin(i, 'unhide', 'List it again', 'Listed') : i.status === 'pending' ? [admin(i, 'approve', 'Approve', 'Approved', true), admin(i, 'decline', 'Decline', 'Declined')]
                      : [admin(i, 'hide', 'Hide', 'Hid'), i.reports > 0 && admin(i, 'dismiss', 'Dismiss reports', 'Dismissed the reports on')]}
                    {takeIt(i)}
                  </Card>
                ))}</ul>
              </section>
            )}
            {mine.length > 0 && (
              <section aria-label="Shared by you">
                <h3>Shared by you</h3>
                <ul>{mine.map(i => (
                  <Card key={i.id} item={i} here={here(i)} phone={phone} line={i.hidden ? 'Hidden by UCT' : STATUS[i.status] || times(i.uses || 0)}>
                    <Sure className={css.quiet} words="Stop sharing" sure="Stop sharing it?" disabled={busy === i.id} onClick={() => act(i, () => unpublishLayout(i.id), `“${i.name}” is no longer shared.`)} />
                  </Card>
                ))}</ul>
              </section>
            )}
            <section aria-label="Shared by members">
              {(mine.length > 0 || (isAdmin && queue.length > 0)) && <h3>Shared by members</h3>}
              {others.length === 0 ? <p className={css.empty}>{mine.length ? 'No one else has shared a board yet.' : 'No one has shared a board yet. Yours could be the first.'}</p> : (
                <ul>{others.map(i => (
                  <Card key={i.id} item={i} here={here(i)} phone={phone} line={`by ${i.author} · ${times(i.uses || 0)}`}>
                    {takeIt(i)}
                    <Report item={i} busy={busy === i.id} onReport={why => act(i, () => reportLayout(i.id, why), 'Reported. Thank you.')} />
                  </Card>
                ))}</ul>
              )}
            </section>
          </>}
        </>}
      </div>
    </Sheet>
  )
}
