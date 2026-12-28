// ── The alert a notification opened the chart on (X1, owner decision D3, 2026-12-20) ──────────────
//
// `/charts?sym=NVDA&alert=<id>` (every price-alert push, web push, bell row and email link; server
// `api/services/view_urls.py`) applies the symbol through the workspace's deep-link door and hands the id to
// `alertSpotlight.js`. This card is the "editable from there" half: what the alert is, whether it went off,
// and the three things a member does next — change the level, set it again, or delete it. The chart draws the
// level as a gold line that pulses for 2 s (StockChart, `mountSpotlightLine`).
//
// ⛔ ONE WRITER PER VERB: `createPriceAlert` / `editPriceAlert` / `deletePriceAlert` (hooks/useWatchlistAlerts.js)
// — this card never posts by itself. ⛔ A triggered alert is a record (the server refuses to rewrite it), so
// "Set again" CREATES a new alert at the typed level and the spotlight moves onto it.
// Same card at every width: the browser, the desktop app, the iPhone/iPad app and Android all load this page.
//
// ⭐ Lane R1 (2026-12-22): the desktop half of the alert options the phone sheet got in #6021. A % move alert ("up 5%
// on the day") opens here too, and an armed alert's Goes off (once / every time) and Expires are edited here, in the
// phone sheet's words (lib/alertKinds.js). "Set again" keeps the alert's kind. ⛔ A move alert's level is a PERCENT,
// so the chart gets no flat line for it (its level moves with the session before's close).
// Lane R1 #2: an alert whose expiry passed before it went off says EXPIRED (an expiry's bell notice opens it here),
// and Renew sets it again with a fresh expiry (the same length of life it had) and clears the expired row.

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import useSWR from 'swr'
import { useAlertSpotlight, setAlertSpotlight, updateAlertSpotlight } from '../../lib/alertSpotlight'
import { createPriceAlert } from '../../hooks/useWatchlistAlerts'
import { editPriceAlert, deletePriceAlert } from '../../hooks/priceAlertEdits'
import { alertRefusal } from '../../lib/priceAlert'
import { alertPriceText } from '../../lib/alertPrice'
import {
  ALL_ALERTS_KEY, PCT_MOVE, alertState, expiredOn, expiryFor, fmtDay, fmtPct, isMoveAlert, levelOk as levelIsOk,
  newAlertBody, optionTags, renewExpiry,
} from '../../lib/alertKinds'
import AlertOptionSelects from './AlertOptionSelects'
import styles from './AlertSpotlightCard.module.css'
import { ALERTS_V2 } from '../../alerts2/flag'
import { openCreateAlert } from '../../alerts2/popBus'

/** The same key the Alerts widget and /alerts read (SWR shares the request): every alert, fired and % move ones included. */
export const SPOTLIGHT_ALERTS_KEY = ALL_ALERTS_KEY
const fetcher = (url) => fetch(url, { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : []))

const levelText = (row) => alertPriceText(row.sym, row.target_price)

function whenText(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const sameDay = d.toDateString() === new Date().toDateString()
  return sameDay
    ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** Pure: what the card says about a row. */
export function describeAlert(row, now = new Date()) {
  if (!row) return null
  const state = alertState(row, now)
  const armed = state === 'armed'
  const expired = state === 'expired'
  const sloped = row.alert_type === 'trendline'
  const bound = !!row.drawing_id || sloped
  const move = isMoveAlert(row)
  const side = row.direction === 'below' ? 'below' : 'above'
  const pct = fmtPct(row.target_price)
  let line
  if (expired) {
    line = `Expired before it went off: ${move ? `${side === 'above' ? 'up' : 'down'} ${pct} on the day` : `${side} ${levelText(row)}`}`
  } else if (move) {
    line = armed
      ? `Alerts when it is ${side === 'above' ? 'up' : 'down'} ${pct} on the day`
      : `Was ${side === 'above' ? 'up' : 'down'} ${pct} on the day`
  } else {
    line = armed
      ? `Alerts when ${side === 'above' ? 'it rises above' : 'it drops below'} ${levelText(row)}${sloped ? ' (follows your line)' : ''}`
      : `${side === 'above' ? 'Crossed above' : 'Dropped below'} ${levelText(row)}`
  }
  return {
    armed,
    expired,
    bound,
    sloped,
    move,
    side,
    repeat: !!row.repeat,
    expiresAt: row.expires_at || null,
    sym: String(row.sym || '').toUpperCase(),
    level: Number(row.target_price),
    status: armed ? 'Armed'
      : expired ? `Expired${expiredOn(row) ? ` ${expiredOn(row)}` : ''}`
      : `Went off${whenText(row.triggered_at) ? ` ${whenText(row.triggered_at)}` : ''}`,
    line,
    // " · every time · until Dec 29", without the leading separator: the phone sheet's row tags.
    tags: optionTags(row).replace(/^ · /, ''),
  }
}

export default function AlertSpotlightCard({ setGroupSym = null }) {
  const spot = useAlertSpotlight()
  const { data, isLoading } = useSWR(spot ? SPOTLIGHT_ALERTS_KEY : null, fetcher, { dedupingInterval: 5000 })
  const row = useMemo(
    () => (spot && Array.isArray(data) ? data.find((a) => String(a?.id) === spot.id) || null : null),
    [spot, data],
  )
  const info = useMemo(() => describeAlert(row), [row])
  const [price, setPrice] = useState('')
  const [side, setSide] = useState('above')
  const [repeat, setRepeat] = useState(false)
  const [expiry, setExpiry] = useState('never')    // an EXPIRY_CHOICES key, or 'keep' (the alert's own expiry)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState(null)
  const seededFor = useRef(null)
  const pushedLevel = useRef(null)
  const cardRef = useRef(null)

  // Seed the inputs from the row once per alert, and hand its level to the chart line.
  useEffect(() => {
    if (!spot || !row || !info) return
    // ⛔ Keyed on the ROW (id + level + side), never on the spotlight: a Save re-pulses the spotlight before the list
    // revalidates, and re-seeding then would put the OLD level back in the field and on the chart.
    const rowKey = `${spot.id}:${info.level}:${info.side}:${info.repeat}:${info.expiresAt}`
    if (seededFor.current !== rowKey) {
      seededFor.current = rowKey
      setPrice(Number.isFinite(info.level) ? String(info.level) : '')
      setSide(info.side)
      setRepeat(info.repeat)
      // An expired alert's Renew offers the length of life it had; a fired one's Set again, none.
      setExpiry(info.armed && info.expiresAt ? 'keep' : info.expired ? renewExpiry(row).choice : 'never')
    }
    // A sloped line's level moves with time: its drawing already shows it, a flat line would mislead. A % move
    // alert's number is a percent, never a price on this chart.
    const flat = !info.sloped && !info.move
    if (pushedLevel.current !== rowKey || (spot.price == null && flat)) {
      pushedLevel.current = rowKey
      updateAlertSpotlight(spot.id, { sym: info.sym, price: flat ? info.level : null })
    }
    // A link with no symbol (`/charts?alert=<id>`): the alert names it.
    if (!spot.sym && info.sym && typeof setGroupSym === 'function') setGroupSym('A', info.sym)
  }, [spot, row, info, setGroupSym])

  // Alerts v2 (owner 12-28): a notification opens the centered alert window, not this card. The chart is already on the
  // symbol (the deep link did that, or the line below for a link without one); the spotlight is then done.
  useEffect(() => {
    if (!ALERTS_V2 || !spot || !row || !info) return
    if (!spot.sym && info.sym && typeof setGroupSym === 'function') setGroupSym('A', info.sym)
    openCreateAlert({ edit: row })
    setAlertSpotlight(null)
  }, [spot, row, info, setGroupSym])

  // A different alert in the spotlight: its own card, not the last one's message.
  useEffect(() => { setNote(null) }, [spot?.id])

  // Focus the card once it has something to say, so a screen reader announces it and Esc reaches it.
  useEffect(() => { if (row) cardRef.current?.focus?.({ preventScroll: true }) }, [row])

  if (!spot || typeof document === 'undefined') return null
  if (ALERTS_V2 && row) return null       // handed to the alert window above
  const close = () => setAlertSpotlight(null)
  const level = Number(price)
  const levelOk = !!info && levelIsOk(info.move ? PCT_MOVE : 'price', price, side)
  // What an armed alert's Save sends besides its level and side: only what the member changed, so an untouched
  // option is never rewritten (and the card's plain edit stays `{target_price, direction}`).
  const optionChanges = {}
  if (info && repeat !== info.repeat) optionChanges.repeat = repeat
  if (info && expiry !== 'keep' && !(expiry === 'never' && !info.expiresAt)) optionChanges.expires_at = expiryFor(expiry)
  const changed = info && (level !== info.level || side !== info.side || Object.keys(optionChanges).length > 0)

  async function save() {
    if (!info || !levelOk || busy) return
    setBusy(true)
    setNote(null)
    try {
      const flatPrice = info.move ? null : level
      if (info.armed) {
        const r = await editPriceAlert(spot.id, { target_price: level, direction: side, ...optionChanges })
        if (!r.ok) { setNote({ bad: true, text: r.error }); return }
        setAlertSpotlight({ id: spot.id, sym: info.sym, price: flatPrice })   // re-pulse at the new level
        setNote({ bad: false, text: 'Saved.' })
      } else {
        // A fired alert is a record: a NEW alert of the same kind, with the options as they stand in the card.
        const r = await createPriceAlert(newAlertBody({
          sym: info.sym, kind: info.move ? PCT_MOVE : 'price', value: level, direction: side, repeat, expiry,
        }))
        const refusal = alertRefusal(r)
        if (refusal) { setNote({ bad: true, text: refusal }); return }
        // Renew: the expired row has done its job once the new one is set (a fired row stays: it is a record).
        if (info.expired) await deletePriceAlert(spot.id)
        if (r.alert?.id) setAlertSpotlight({ id: r.alert.id, sym: info.sym, price: flatPrice })
        setNote({ bad: false, text: info.expired ? 'Renewed.' : 'Alert set.' })
      }
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (busy) return
    setBusy(true)
    const ok = await deletePriceAlert(spot.id)
    setBusy(false)
    if (ok) close()
    else setNote({ bad: true, text: 'Could not delete it. Check your connection and try again.' })
  }

  const title = info ? `${info.sym} alert` : 'Alert'
  return createPortal(
    <section
      ref={cardRef}
      tabIndex={-1}
      className={styles.card}
      aria-label={title}
      data-testid="alert-spotlight-card"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }}
    >
      <header className={styles.head}>
        <span className={styles.title}>{title}</span>
        {info && <span className={info.armed ? styles.chipArmed : styles.chipOff}>{info.status}</span>}
        <button type="button" className={styles.close} onClick={close} aria-label="Close the alert card">×</button>
      </header>
      {!info && (
        <p className={styles.line} role="status">
          {isLoading || !Array.isArray(data) ? 'Loading your alert…' : 'This alert was deleted, or it is on another account.'}
        </p>
      )}
      {info && <p className={styles.line}>{info.line}</p>}
      {info && info.tags && <p className={styles.hint} data-testid="alert-card-tags">{info.tags}</p>}
      {info && info.bound && info.armed && (
        <p className={styles.hint}>This alert follows a line on your chart. Move the line to change it.</p>
      )}
      {info && !(info.bound && info.armed) && (
        <form className={styles.edit} onSubmit={(e) => { e.preventDefault(); save() }}>
          <div className={styles.sides} role="group" aria-label="When to alert">
            {['above', 'below'].map((s) => (
              <button key={s} type="button" aria-pressed={side === s}
                className={side === s ? styles.sideOn : styles.side} onClick={() => setSide(s)}>
                {s === 'above' ? (info.move ? 'Up' : 'Above') : (info.move ? 'Down' : 'Below')}
              </button>
            ))}
          </div>
          <label className={`${styles.priceWrap}${info.move ? ` ${styles.pct}` : ''}`}>
            <span className={styles.srOnly}>{info.move ? 'Move in percent' : 'Alert price'}</span>
            <input className={styles.price} inputMode="decimal" type="number" step="any" min="0"
              value={price} onChange={(e) => setPrice(e.target.value)} aria-invalid={!levelOk} />
          </label>
          <button type="submit" className={styles.primary} disabled={busy || !levelOk || (info.armed && !changed)}>
            {info.armed ? 'Save' : info.expired ? 'Renew' : 'Set again'}
          </button>
          <AlertOptionSelects className={styles.options} repeat={repeat} onRepeat={setRepeat}
            expiry={expiry} onExpiry={setExpiry}
            keepLabel={info.armed && info.expiresAt ? `Until ${fmtDay(info.expiresAt)}` : null} />
        </form>
      )}
      {info && (
        <div className={styles.foot}>
          <button type="button" className={styles.danger} onClick={remove} disabled={busy}>Delete</button>
          {note && <span className={note.bad ? styles.noteBad : styles.noteOk} role="status">{note.text}</span>}
        </div>
      )}
    </section>,
    document.body,
  )
}
