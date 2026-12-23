// ── /alerts — every price alert, armed or gone off, at one URL (X7, 2026-12-20) ───────────────────────
//
// The view a notification, a widget, a quick action or a shared link names when it means "my alerts". The bell lists
// what FIRED (notifications); this page lists the ALERTS themselves (`GET /api/watchlist-alerts?active_only=false`, the
// same list the charts' Alerts widget reads). A row opens its chart with that alert highlighted and editable
// (`/charts?sym=…&alert=<id>`, X1 / owner decision D3), and Delete removes it here.
// Same page at every width (the browser, the desktop app, the iPhone/iPad app, Android): a list, 44 px rows on touch.
// Lane R1 (2026-12-22): the full list (`include_moves=true`), so a % move alert set on a phone is here too, and each
// row says its options ("every time", "until Dec 29") in the phone sheet's words (lib/alertKinds.js).
// Lane R1 #2: an alert whose expiry passed before it went off is listed as EXPIRED (never silently gone, and never
// "went off"), with a one-tap Renew: the same alert again with a fresh expiry, and the expired row cleared.
// ⭐ Two panes in a landscape tablet window (lane R2, the iPad): a row opens that stock's page DOCKED on the right
// (TickerHubSheet, MQ.dockPane), the row stays marked as the one shown, ↑/↓ walk the rows and show each in turn, and
// Edit opens the alert on its chart as a row does everywhere else.
import { lazy, Suspense, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useSWRConfig } from 'swr'
import useMobileSWR from '../hooks/useMobileSWR'
import { chartsLinkPath } from '../lib/chartDeepLink'
import { deletePriceAlert } from '../hooks/priceAlertEdits'
import { createPriceAlert } from '../hooks/useWatchlistAlerts'
import { alertRefusal } from '../lib/priceAlert'
import { ALL_ALERTS_KEY, alertState, expiredOn, isMoveAlert, fmtPct, optionTags, renewBody } from '../lib/alertKinds'
import SendToPhone from '../components/SendToPhone'
import PullToRefresh from '../components/PullToRefresh'
import { useTickerHub } from '../components/mobile/TickerHubContext'
import useMediaQuery from '../hooks/useMediaQuery'
import { MQ } from '../styles/breakpoints'
import { quoteNumber, quotePrice } from '../lib/presentation/quoteFormat'
import { etDate, etTime } from '../lib/presentation/marketTime'
import ErrorState from '../components/ErrorState'
import NewAlertDoor from './NewAlertDoor'
import { showAppToast } from '../lib/appToast'
import styles from './AlertsCenter.module.css'

// Lazy, off the /alerts route's preload list (the Notebook first-open byte budget counts the main chunk's map). It draws
// nothing until its alerts arrive, so loading it later moves nothing on screen.
const IndicatorAlertsSection = lazy(() => import('./IndicatorAlertsSection'))

export const ALERTS_LIST_KEY = ALL_ALERTS_KEY
/** The bell's feed (components/AlertBell.jsx keys it `[url, userId]`): a pull here refreshes it too. */
export const isBellFeedKey = (k) => Array.isArray(k) && typeof k[0] === 'string' && k[0].startsWith('/api/alerts?')
const fetcher = (url) => fetch(url, { credentials: 'same-origin' })
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))

// lib/presentation/quoteFormat: "$1,234.56", "$0.0045", the same text as every other phone screen.
const money = (v) => quotePrice(quoteNumber(v), { dollar: true })
// When it went off, in the market's time with its zone: "Dec 22 at 9:32 AM ET" (it said the day only, with no zone).
const day = (iso) => (etDate(iso) ? `${etDate(iso)} at ${etTime(iso)}` : '')

/** Armed first (newest first), then the ones that went off (most recent first), then the expired ones (the most
 *  recently ended first). Pure but for the clock an expiry is read against. */
export function splitAlerts(rows, now = new Date()) {
  const list = Array.isArray(rows) ? rows.filter((r) => r && r.id && r.sym) : []
  const at = (r) => Date.parse(r.triggered_at || r.created_at || '') || 0
  const ended = (r) => Date.parse(r.expires_at || '') || 0
  const of = (state) => list.filter((r) => alertState(r, now) === state)
  return {
    armed: of('armed').sort((a, b) => at(b) - at(a)),
    fired: of('fired').sort((a, b) => at(b) - at(a)),
    expired: of('expired').sort((a, b) => ended(b) - ended(a)),
  }
}

export function describeRow(r, now = new Date()) {
  const side = r.direction === 'below' ? 'below' : 'above'
  const on = day(r.triggered_at)
  if (alertState(r, now) === 'expired') {
    const what = isMoveAlert(r)
      ? `${side === 'above' ? 'up' : 'down'} ${fmtPct(r.target_price)} on the day`
      : `${side} ${money(r.target_price)}`
    return `Expired${expiredOn(r) ? ` ${expiredOn(r)}` : ''} before it went off: ${what}`
  }
  if (isMoveAlert(r)) {
    // ⛔ target_price is the PERCENT here, never a dollar amount.
    const move = `${side === 'above' ? 'up' : 'down'} ${fmtPct(r.target_price)} on the day`
    if (r.is_active) return `When it is ${move}${optionTags(r)}`
    return `Was ${move}${on ? ` on ${on}` : ''}`
  }
  const kind = r.alert_type === 'trendline' ? ' (follows a line)' : r.drawing_id ? ' (a line on your chart)' : ''
  if (r.is_active) return `When it goes ${side} ${money(r.target_price)}${kind}${optionTags(r)}`
  return `${side === 'above' ? 'Crossed above' : 'Dropped below'} ${money(r.target_price)}${on ? ` on ${on}` : ''}`
}

function Row({ r, onRemove, onRenew, busy, docked, shown, onShow }) {
  const sym = String(r.sym).toUpperCase()
  const chart = chartsLinkPath({ symbol: sym, alert: r.id })
  return (
    <li className={`${styles.row} ${shown ? styles.shown : ''}`}>
      <Link className={styles.open} to={chart} data-alert-row=""
        aria-current={shown ? 'true' : undefined}
        onClick={docked ? (e) => { e.preventDefault(); onShow(sym) } : undefined}
        aria-label={`${sym}: ${describeRow(r)}. ${docked ? 'Show its stock page' : 'Open on the chart'}`}>
        <span className={styles.sym}>{sym}</span>
        <span className={styles.what}>{describeRow(r)}</span>
      </Link>
      {/* Two panes: the row shows the stock beside the list, so the chart (where an alert is changed) is its own door. */}
      {docked && (
        <Link className={styles.del} to={chart} aria-label={`Edit the ${sym} alert on its chart`}>Edit</Link>
      )}
      {/* Send to my phone (Lane P, X8): this alert on its chart, on the member's own phone (nothing on a phone). */}
      <SendToPhone alert={{ symbol: sym, id: r.id }} iconOnly label={`Send the ${sym} alert to my phone`} />
      {onRenew && (
        <button type="button" className={styles.renew} onClick={() => onRenew(r)} disabled={busy}
          aria-label={`Renew the ${sym} alert`}>Renew</button>
      )}
      <button type="button" className={styles.del} onClick={() => onRemove(r.id)} disabled={busy}
        aria-label={`Delete the ${sym} alert at ${isMoveAlert(r) ? fmtPct(r.target_price) : money(r.target_price)}`}>Delete</button>
    </li>
  )
}

export default function AlertsCenter() {
  // useMobileSWR, decided (pollingSites.rail.test.js): this page is opened on phones (the iPhone and Android apps open
  // /alerts from a notification), so the 60 s tick halves on touch and stops while the app is hidden; the wrapper
  // keeps the app-global revalidateOnFocus off. A delete re-reads at once (`mutate`), so nothing waits on the tick.
  const { data, error, mutate } = useMobileSWR(ALERTS_LIST_KEY, fetcher, { refreshInterval: 60000 })
  const { armed, fired, expired } = useMemo(() => splitAlerts(data), [data])
  const [busy, setBusy] = useState(null)
  const [note, setNote] = useState(null)
  const docked = useMediaQuery(MQ.dockPane)
  const { sym: hubSym, openTicker } = useTickerHub()
  // The row whose stock the docked panel shows: the first one with that symbol (two alerts can name one stock).
  const shownId = docked && hubSym
    ? [...armed, ...fired, ...expired].find((r) => String(r.sym).toUpperCase() === hubSym)?.id
    : null
  const pageRef = useRef(null)
  // ↑/↓ on a row move to the next or previous row (and, in two panes, show it), Home/End to the first and last. An
  // element key handler: it acts only while focus is on a row of this list, so it can take no key from anything else.
  const onRowKey = (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || !e.target.matches?.('[data-alert-row]')) return
    const rows = [...(pageRef.current?.querySelectorAll('[data-alert-row]') || [])]
    const i = rows.indexOf(e.target)
    const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1 }[e.key]
    if (to == null || i < 0 || to < 0 || to >= rows.length) return
    e.preventDefault()
    rows[to].focus()
    if (docked) rows[to].click()
  }

  async function onRemove(id) {
    setBusy(id)
    setNote(null)
    const ok = await deletePriceAlert(id)
    setBusy(null)
    // a failed action speaks through the app's one toast (top-tier audit round 2, Lane E2)
    if (!ok) showAppToast('Could not delete it. Check your connection and try again.')
    mutate()
  }

  // Renew an expired alert: the same alert again with a fresh expiry; the expired row is cleared once it is set.
  async function onRenew(r) {
    setBusy(r.id)
    setNote(null)
    const refused = alertRefusal(await createPriceAlert(renewBody(r)))
    if (refused) { setBusy(null); showAppToast(refused); return }
    await deletePriceAlert(r.id)
    setBusy(null)
    setNote(`Renewed: ${String(r.sym).toUpperCase()}.`)
    mutate()
  }

  // Pull to refresh on a phone (lane A1): this list and the bell's feed, both re-read in place, never a page reload.
  const { mutate: mutateKey } = useSWRConfig()
  const refresh = () => Promise.all([mutate(), mutateKey(isBellFeedKey)])

  return (
    <PullToRefresh onRefresh={refresh}>
    <div className={styles.page} data-testid="alerts-center" ref={pageRef} onKeyDown={onRowKey}>
      {/* Lane AL (round 3, #3): "New alert" beside the title: pick a symbol, then the phone alert sheet (NewAlertDoor). */}
      <div className={styles.head}>
        <h1 className={styles.title}>Price alerts</h1>
        <NewAlertDoor />
      </div>
      <p className={styles.sub}>Open an alert on its chart to change it or set it again.</p>
      {note && <p className={styles.note} role="status">{note}</p>}
      {/* a failed read is said, with Retry that asks again in place (never a page reload) */}
      {error && !data && <ErrorState compact testId="alerts-error" message="Your alerts could not be loaded right now." onRetry={() => mutate()} />}
      {!error && !data && <p className={styles.sub} role="status">Loading…</p>}
      {data && armed.length + fired.length + expired.length === 0 && (
        <p className={styles.empty}>No price alerts yet. Press New alert above, or set one from any chart.</p>
      )}
      {armed.length > 0 && (
        <section aria-labelledby="alerts-armed">
          <h2 id="alerts-armed" className={styles.h2}>Armed ({armed.length})</h2>
          <ul className={styles.list}>
            {armed.map((r) => <Row key={r.id} r={r} onRemove={onRemove} busy={busy === r.id}
              docked={docked} shown={shownId === r.id} onShow={openTicker} />)}
          </ul>
        </section>
      )}
      {fired.length > 0 && (
        <section aria-labelledby="alerts-fired">
          <h2 id="alerts-fired" className={styles.h2}>Went off ({fired.length})</h2>
          <ul className={styles.list}>
            {fired.map((r) => <Row key={r.id} r={r} onRemove={onRemove} busy={busy === r.id}
              docked={docked} shown={shownId === r.id} onShow={openTicker} />)}
          </ul>
        </section>
      )}
      {expired.length > 0 && (
        <section aria-labelledby="alerts-expired">
          <h2 id="alerts-expired" className={styles.h2}>Expired ({expired.length})</h2>
          <ul className={styles.list}>
            {expired.map((r) => <Row key={r.id} r={r} onRemove={onRemove} onRenew={onRenew} busy={busy === r.id}
              docked={docked} shown={shownId === r.id} onShow={openTicker} />)}
          </ul>
        </section>
      )}
      {/* Lane AL (round 3, #3): the member's indicator alerts, below the price alerts (the phone sheet's model). */}
      <Suspense fallback={null}>
        <IndicatorAlertsSection docked={docked} shownSym={shownId ? null : hubSym} onShow={openTicker} />
      </Suspense>
    </div>
    </PullToRefresh>
  )
}
