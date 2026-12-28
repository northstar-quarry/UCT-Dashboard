/* The symbol's INDICATOR alerts, in the phone alert sheet (Lane R1 #4, 2026-12-22).
 *
 * Indicator alerts are made on the desktop chart (IndicatorAlertPopover: it reads the chart's own indicator
 * instances, the served catalog and the plot's current value, so the form needs the chart beside it). A phone had no
 * way to see them at all. This lists the symbol's indicator alerts with the desktop's own words and model:
 *   - the request is `useIndicatorAlerts()` with no chart id, byte for byte the alert manager's (every alert the
 *     member owns), filtered to this symbol here, the way the popover filters it;
 *   - the headline is the alert manager's own `headline` (the server's `instance_label`, condition, level, timeframe);
 *   - a fault is the sweep's own sentence (`AlertStateLine`, the component the popover and the manager mount);
 *   - On / Off and Delete are the doors the desktop uses (`toggleIndicatorAlert`, `deleteIndicatorAlert`).
 * Making a new indicator alert stays on the desktop chart (said in the sheet, never a dead button).
 *
 * Draws nothing until the member has an indicator alert on this symbol, so the sheet above it never moves for a
 * member who has none.
 */
import { useContext, useState } from 'react'
import { AuthContext } from '../../../context/AuthContext'
import UIcon from '../../../components/ui/UIcon'
import haptics from '../../../components/mobile/haptics'
import { useIndicatorAlerts, toggleIndicatorAlert, deleteIndicatorAlert } from '../../../hooks/useIndicatorAlerts'
import useAlertHeadline from '../../../hooks/useAlertHeadline'
import AlertStateLine from '../../../components/chart/alertState'
import styles from './MobileCharts.module.css'
import as from './MobileAlertSheet.module.css'

// ⛔ The sheet must never take its page down: `useIndicatorAlerts` reads `useAuth`, which throws outside an
// AuthProvider (a bare chart surface, a test harness). Signed out or outside the provider, this draws nothing.
export default function IndicatorAlertRows({ sym }) {
  const user = useContext(AuthContext)?.user
  return user ? <Rows sym={sym} /> : null
}

function Rows({ sym }) {
  const { alerts } = useIndicatorAlerts()
  const headline = useAlertHeadline()
  const [busy, setBusy] = useState(null)
  const S = String(sym || '').toUpperCase()
  const rows = alerts.filter((a) => String(a?.sym || '').toUpperCase() === S)
  if (!rows.length) return null

  const run = async (id, fn) => {
    setBusy(id)
    haptics.tap()
    try { await fn(id) } finally { setBusy(null) }
  }

  return (
    <div className={styles.alertList} data-testid="indicator-alerts">
      <div className={styles.sectionLabel}>Indicator alerts on {sym}</div>
      {rows.map((a) => (
        <div key={a.id} className={`${styles.alertRow} ${as.indRow}`} data-indicator-alert={a.id}>
          <span className={as.indMain}>
            <span className={as.indHead}>{headline(a)}</span>
            <AlertStateLine alert={a} className={as.indFault} />
          </span>
          <button type="button" className={`${as.indToggle} ${a.active ? as.indOn : ''}`} disabled={busy === a.id}
            aria-pressed={!!a.active} aria-label={`${headline(a)}: ${a.active ? 'on, turn it off' : 'off, turn it on'}`}
            onClick={() => run(a.id, toggleIndicatorAlert)}>
            {a.active ? 'On' : 'Off'}
          </button>
          <button type="button" className={styles.alertDel} disabled={busy === a.id}
            aria-label={`Delete ${headline(a)}`} onClick={() => run(a.id, deleteIndicatorAlert)}>
            <UIcon name="trash" size={15} gold={false} />
          </button>
        </div>
      ))}
      <div className={as.indHint}>New indicator alerts are set from the bell on the desktop chart.</div>
    </div>
  )
}
