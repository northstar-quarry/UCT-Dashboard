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

import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import useSWR from 'swr'
import { useAlertSpotlight, setAlertSpotlight, updateAlertSpotlight } from '../../lib/alertSpotlight'
import { createPriceAlert } from '../../hooks/useWatchlistAlerts'
import { editPriceAlert, deletePriceAlert } from '../../hooks/priceAlertEdits'
import { alertRefusal } from '../../lib/priceAlert'
import styles from './AlertSpotlightCard.module.css'

/** The same key the Alerts widget reads (SWR shares the request): every alert, fired ones included. */
export const SPOTLIGHT_ALERTS_KEY = '/api/watchlist-alerts?active_only=false'
const fetcher = (url) => fetch(url, { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : []))

const money = (v) => {
  const n = Number(v)
  if (!Number.isFinite(n)) return '—'
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 4 : 2 })}`
}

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
export function describeAlert(row) {
  if (!row) return null
  const armed = !!row.is_active
  const sloped = row.alert_type === 'trendline'
  const bound = !!row.drawing_id || sloped
  const side = row.direction === 'below' ? 'below' : 'above'
  return {
    armed,
    bound,
    sloped,
    side,
    sym: String(row.sym || '').toUpperCase(),
    level: Number(row.target_price),
    status: armed ? 'Armed' : `Went off${whenText(row.triggered_at) ? ` ${whenText(row.triggered_at)}` : ''}`,
    line: armed
      ? `Alerts when ${side === 'above' ? 'it rises above' : 'it drops below'} ${money(row.target_price)}${sloped ? ' (follows your line)' : ''}`
      : `${side === 'above' ? 'Crossed above' : 'Dropped below'} ${money(row.target_price)}`,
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
    const rowKey = `${spot.id}:${info.level}:${info.side}`
    if (seededFor.current !== rowKey) {
      seededFor.current = rowKey
      setPrice(Number.isFinite(info.level) ? String(info.level) : '')
      setSide(info.side)
    }
    // A sloped line's level moves with time: its drawing already shows it, a flat line would mislead.
    if (pushedLevel.current !== rowKey || (spot.price == null && !info.sloped)) {
      pushedLevel.current = rowKey
      updateAlertSpotlight(spot.id, { sym: info.sym, price: info.sloped ? null : info.level })
    }
    // A link with no symbol (`/charts?alert=<id>`): the alert names it.
    if (!spot.sym && info.sym && typeof setGroupSym === 'function') setGroupSym('A', info.sym)
  }, [spot, row, info, setGroupSym])

  // A different alert in the spotlight: its own card, not the last one's message.
  useEffect(() => { setNote(null) }, [spot?.id])

  // Focus the card once it has something to say, so a screen reader announces it and Esc reaches it.
  useEffect(() => { if (row) cardRef.current?.focus?.({ preventScroll: true }) }, [row])

  if (!spot || typeof document === 'undefined') return null
  const close = () => setAlertSpotlight(null)
  const level = Number(price)
  const levelOk = Number.isFinite(level) && level > 0
  const changed = info && (level !== info.level || side !== info.side)

  async function save() {
    if (!info || !levelOk || busy) return
    setBusy(true)
    setNote(null)
    try {
      if (info.armed) {
        const r = await editPriceAlert(spot.id, { target_price: level, direction: side })
        if (!r.ok) { setNote({ bad: true, text: r.error }); return }
        setAlertSpotlight({ id: spot.id, sym: info.sym, price: level })   // re-pulse at the new level
        setNote({ bad: false, text: 'Saved.' })
      } else {
        const r = await createPriceAlert({ sym: info.sym, target_price: level, direction: side })
        const refusal = alertRefusal(r)
        if (refusal) { setNote({ bad: true, text: refusal }); return }
        if (r.alert?.id) setAlertSpotlight({ id: r.alert.id, sym: info.sym, price: level })
        setNote({ bad: false, text: 'Alert set.' })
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
      {info && info.bound && info.armed && (
        <p className={styles.hint}>This alert follows a line on your chart. Move the line to change it.</p>
      )}
      {info && !(info.bound && info.armed) && (
        <form className={styles.edit} onSubmit={(e) => { e.preventDefault(); save() }}>
          <div className={styles.sides} role="group" aria-label="When to alert">
            {['above', 'below'].map((s) => (
              <button key={s} type="button" aria-pressed={side === s}
                className={side === s ? styles.sideOn : styles.side} onClick={() => setSide(s)}>
                {s === 'above' ? 'Above' : 'Below'}
              </button>
            ))}
          </div>
          <label className={styles.priceWrap}>
            <span className={styles.srOnly}>Alert price</span>
            <input className={styles.price} inputMode="decimal" type="number" step="any" min="0"
              value={price} onChange={(e) => setPrice(e.target.value)} aria-invalid={!levelOk} />
          </label>
          <button type="submit" className={styles.primary} disabled={busy || !levelOk || (info.armed && !changed)}>
            {info.armed ? 'Save' : 'Set again'}
          </button>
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
