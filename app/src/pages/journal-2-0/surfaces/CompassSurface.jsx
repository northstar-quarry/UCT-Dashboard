/**
 * Compass surface — renders the Compass page. It is part of a paid plan: an account without one reads what Compass is and
 * where the plans are (never a blank or a broken page, per spec §61). The primary-nav item is also gated in JournalLayout;
 * this is the route-level guard for a direct deep-link.
 */

import { Link, Navigate } from 'react-router-dom'
import { useIsPaid } from '../../../context/AuthContext'
import { PurchaseSurface, useBillingMode } from '../../../lib/billingMode'
import { UPGRADE_PATH } from '../../../constants/freePages'
import CompassTab from '../tabs/CompassTab'
import w from '../components/CoachWriting.module.css'
import c from '../components/compass/compass.module.css'

export default function CompassSurface() {
  const isPaid = useIsPaid()
  const sells = useBillingMode() === 'web'

  // In the phone apps there is no teaser (App Store 3.1.1 / 3.1.3(b), owner decision 2026-12-22): an account without
  // access goes where AuthGuard sends it, the upgrade path, which the app draws as its no-access screen.
  if (!isPaid && !sells) return <Navigate to={UPGRADE_PATH} replace />
  if (!isPaid) {
    return (
      <div className={c.none}>
        <p>Compass, your trading coach, comes with a paid plan. Upgrade to unlock Compass.</p>
        <PurchaseSurface><Link className={w.act} to={UPGRADE_PATH}>See the plans</Link></PurchaseSurface>
      </div>
    )
  }

  return <CompassTab />
}
