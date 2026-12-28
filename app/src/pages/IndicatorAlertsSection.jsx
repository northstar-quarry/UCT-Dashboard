// app/src/pages/IndicatorAlertsSection.jsx — the member's INDICATOR alerts on /alerts (Lane AL, round 3, #3).
//
// /alerts listed price alerts only, so an RSI or moving-average alert set on the desktop chart was nowhere in "my
// alerts". This is the phone alert sheet's model (IndicatorAlertRows, #6062), over every symbol instead of one:
//   - the request is `useIndicatorAlerts()` with no chart id: the alert manager's own read (every alert the member
//     owns) and its own 30 s poll, so this adds no request and no polling site;
//   - each row says the alert manager's `headline` (the server's label, condition, level, timeframe), and a fault is
//     the sweep's own sentence (`AlertStateLine`);
//   - On / Off and Delete are the desktop's doors (`toggleIndicatorAlert`, `deleteIndicatorAlert`).
// A row opens the symbol's chart (or, in two panes, shows its stock beside the list, as a price alert row does).
// Draws nothing until the member has an indicator alert, and it sits below the price alerts, so nothing above moves.
import { useContext, useState } from 'react'
import { Link } from 'react-router-dom'
import { AuthContext } from '../context/AuthContext'
import { useIndicatorAlerts, toggleIndicatorAlert, deleteIndicatorAlert } from '../hooks/useIndicatorAlerts'
import useAlertHeadline from '../hooks/useAlertHeadline'
import AlertStateLine from '../components/chart/alertState'
import { chartsLinkPath } from '../lib/chartDeepLink'
import haptics from '../components/mobile/haptics'
import { showAppToast, FAILED_TOAST } from '../lib/appToast'
import styles from './AlertsCenter.module.css'

// ⛔ `useIndicatorAlerts` reads `useAuth`, which throws outside an AuthProvider: signed out (or no provider) it draws
// nothing, exactly as the phone sheet's rows do.
export default function IndicatorAlertsSection(props) {
  const user = useContext(AuthContext)?.user
  return user ? <Section {...props} /> : null
}

/** The rows to list, in the server's order (newest first: `ORDER BY created_at DESC`); a row without an id or a
 *  symbol is dropped, never drawn as a blank. */
export function indicatorRows(list) {
  return Array.isArray(list) ? list.filter((a) => a && a.id != null && a.sym) : []
}

function Section({ docked = false, shownSym = null, onShow }) {
  const { alerts } = useIndicatorAlerts()
  const headline = useAlertHeadline()
  const [busy, setBusy] = useState(null)
  const rows = indicatorRows(alerts)
  if (!rows.length) return null

  const run = async (id, fn, failed) => {
    setBusy(id)
    haptics.tap()
    try {
      const r = await fn(id)
      if (fn === toggleIndicatorAlert && r == null) showAppToast(failed, 'error', FAILED_TOAST)
    } finally { setBusy(null) }
  }

  return (
    <section aria-labelledby="alerts-indicator" data-testid="alerts-indicator">
      <h2 id="alerts-indicator" className={styles.h2}>Indicator alerts ({rows.length})</h2>
      <ul className={styles.list}>
        {rows.map((a) => {
          const sym = String(a.sym).toUpperCase()
          const what = headline(a)
          const shown = docked && shownSym === sym
          return (
            <li key={a.id} className={`${styles.row} ${shown ? styles.shown : ''}`} data-indicator-alert={a.id}>
              <Link className={styles.open} to={chartsLinkPath({ symbol: sym })} data-alert-row=""
                aria-current={shown ? 'true' : undefined}
                onClick={docked ? (e) => { e.preventDefault(); onShow?.(sym) } : undefined}
                aria-label={`${sym}: ${what}${a.active ? '' : ', off'}. ${docked ? 'Show its stock page' : 'Open on the chart'}`}>
                <span className={styles.sym}>{sym}</span>
                <span className={styles.what}>
                  {what}{!a.active && <span className={styles.offTag}> · off</span>}
                  <AlertStateLine alert={a} className={styles.fault} />
                </span>
              </Link>
              <button type="button" className={`${styles.del} ${a.active ? styles.onOn : ''}`} disabled={busy === a.id}
                aria-pressed={!!a.active} aria-label={`${sym} ${what}: ${a.active ? 'on, turn it off' : 'off, turn it on'}`}
                onClick={() => run(a.id, toggleIndicatorAlert, 'Could not change it. Check your connection and try again.')}>
                {a.active ? 'On' : 'Off'}
              </button>
              <button type="button" className={styles.del} disabled={busy === a.id}
                aria-label={`Delete the ${sym} ${what} alert`}
                onClick={() => run(a.id, deleteIndicatorAlert)}>Delete</button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
