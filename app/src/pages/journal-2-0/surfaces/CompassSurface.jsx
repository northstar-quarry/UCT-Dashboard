/**
 * Compass surface — renders the existing Compass tab. Paid-gated: free users
 * see a designed teaser (never a blank / broken surface, per spec §61) instead
 * of the AI-cost Compass tab. The primary-nav item is also gated in
 * JournalLayout; this is the route-level guard for a direct deep-link.
 */

import { Navigate } from 'react-router-dom'
import { useIsPaid } from '../../../context/AuthContext'
import { useBillingMode } from '../../../lib/billingMode'
import { UPGRADE_PATH } from '../../../constants/freePages'
import CompassTab from '../tabs/CompassTab'
import styles from '../JournalLayout.module.css'

export default function CompassSurface() {
  const isPaid = useIsPaid()
  const sells = useBillingMode() === 'web'

  // In the phone apps there is no teaser (App Store 3.1.1 / 3.1.3(b), owner decision 2026-12-22): an account without
  // access goes where AuthGuard sends it, the upgrade path, which the app draws as its no-access screen.
  if (!isPaid && !sells) return <Navigate to={UPGRADE_PATH} replace />
  if (!isPaid) {
    return (
      <div className={styles.placeholder}>
        <p className={styles.placeholderTitle}>Compass — your AI trading coach</p>
        <p className={styles.placeholderHint}>
          Pre-trade verdicts, daily recaps, and a coach that learns your edge.
          Upgrade to unlock Compass.
        </p>
      </div>
    )
  }

  return <CompassTab />
}
