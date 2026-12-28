// ── The alert a notification opened the chart on (X1, owner decision D3, 2026-12-20) ──────────────
//
// `/charts?sym=NVDA&alert=<id>` (every price-alert push, web push, bell row and email link; server
// `api/services/view_urls.py`) applies the symbol through the workspace's deep-link door and hands the id to
// `alertSpotlight.js`. This card is the "editable from there" half: what the alert is, whether it went off,
// and the three things a member does next — change the level, set it again, or delete it. The chart draws the
// level as a gold line that pulses for 2 s (StockChart, `mountSpotlightLine`).
//
// ⭐ Alerts v2 (2026-12-28, v1 removed): the alert itself opens in the centered alert window
// (alerts2/EditAlertWindow, via openCreateAlert({ edit: row })) — save, set again, renew, delete, pause, note.
// What is left here is the hand-off and the one state that window cannot show: the alert is still loading, or it is
// gone (deleted, or on another account). `describeAlert` stays: the plain words for a row.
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

import { useEffect, useMemo } from 'react'
import { createPortal } from 'react-dom'
import useSWR from 'swr'
import { useAlertSpotlight, setAlertSpotlight } from '../../lib/alertSpotlight'
import { alertPriceText } from '../../lib/alertPrice'
import { ALL_ALERTS_KEY, alertState, expiredOn, fmtPct, isMoveAlert, optionTags } from '../../lib/alertKinds'
import styles from './AlertSpotlightCard.module.css'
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

  // The alert is found: the chart goes to its symbol (a link without one names none), the centered window opens on
  // it, and the spotlight is done.
  useEffect(() => {
    if (!spot || !row) return
    const sym = String(row.sym || '').toUpperCase()
    // (2026-12-28, the review of #6671, finding 6) Written from this effect, and said so: the Charts page freshens no
    // hidden layer for it (pages/charts/freshenPress.js).
    if (!spot.sym && sym && typeof setGroupSym === 'function') setGroupSym('A', sym, { fromEffect: true })
    openCreateAlert({ edit: row })
    setAlertSpotlight(null)
  }, [spot, row, setGroupSym])

  if (!spot || row || typeof document === 'undefined') return null
  const close = () => setAlertSpotlight(null)
  return createPortal(
    <section
      tabIndex={-1}
      className={styles.card}
      aria-label="Alert"
      data-testid="alert-spotlight-card"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close() } }}
    >
      <header className={styles.head}>
        <span className={styles.title}>Alert</span>
        <button type="button" className={styles.close} onClick={close} aria-label="Close the alert card">×</button>
      </header>
      <p className={styles.line} role="status">
        {isLoading || !Array.isArray(data) ? 'Loading your alert…' : 'This alert was deleted, or it is on another account.'}
      </p>
    </section>,
    document.body,
  )
}
