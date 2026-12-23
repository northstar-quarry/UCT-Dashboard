import { Navigate, useNavigate } from 'react-router-dom'
import UIcon from '../../components/ui/UIcon'
import { PurchaseSurface, useBillingMode } from '../../lib/billingMode'
import { UPGRADE_PATH } from '../../constants/freePages'
import styles from './ResearchPage.module.css'

export default function PaywallTeaser({ sym }) {
  const navigate = useNavigate()
  const sells = useBillingMode() === 'web'
  // In the phone apps there is no teaser (App Store 3.1.1 / 3.1.3(b), owner decision 2026-12-22): an account without
  // access goes where AuthGuard sends it, the upgrade path, which the app draws as its no-access screen.
  if (!sells) return <Navigate to={UPGRADE_PATH} replace />
  return (
    <div className={styles.paywall}>
      <div className={styles.paywallGlass}>
        <h2 className={styles.paywallTitle}>Unlock {sym} Research</h2>
        <p className={styles.paywallSub}>
          Full financial statements, forward estimates, proprietary UCT Ratings,
          ownership &amp; short interest, earnings-call transcripts, and more — the
          complete institutional-grade research dossier.
        </p>
        <ul className={styles.paywallList}>
          <li><UIcon name="breadth" size={13} className={styles.paywallIcon} />5-year &amp; 8-quarter growth, margins, balance sheet &amp; cash flow</li>
          <li><UIcon name="patterns" size={13} className={styles.paywallIcon} />UCT Composite + EPS / Relative Strength / Growth / Value ratings</li>
          <li><UIcon name="dollar" size={13} className={styles.paywallIcon} />Institutional ownership, insider activity, short interest</li>
          <li><UIcon name="mic" size={13} className={styles.paywallIcon} />AI call recaps + full transcripts with TTS</li>
        </ul>
        {/* Free users are blocked from /settings by AuthGuard (isPaid gate) —
            routing there would immediately bounce them back to Morning Wire
            with no explanation. /subscribe is the free-accessible upgrade
            page (mirrors the locked NavBar/MoreSheet items' CTA target). */}
        <PurchaseSurface>
          <button className={styles.paywallCta} onClick={() => navigate('/subscribe')}>
            Upgrade to unlock →
          </button>
        </PurchaseSurface>
      </div>
    </div>
  )
}
