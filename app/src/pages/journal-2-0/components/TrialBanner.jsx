/**
 * The line for a member on trial: one slim, honest notice, the whole of it a link (NOT a stacked control band).
 *
 * Two trial shapes, one banner:
 *   • Stripe card-required trial (subscription.status === 'trialing'): the
 *     user already has full paid access; keep the no-surprise-charge promise
 *     loud, with the day the plan starts, linking to Settings (manage/cancel).
 *   • Legacy card-free window (trial.active from /me — accounts created
 *     before the 2026-07-13 no-card cutover): "N days left" linking to
 *     /pricing. These windows all lapse by 2026-07-20.
 *
 * Paid/admin users show neither (trial.active is forced false server-side,
 * and a converted subscription is no longer 'trialing').
 */
import { Link } from 'react-router-dom'
import { useAuth } from '../../../context/AuthContext'
import { useBillingMode } from '../../../lib/billingMode'
import styles from './TrialBanner.module.css'

function convertDate(iso) {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

export default function TrialBanner() {
  const { trial, subscription } = useAuth()
  // a trial banner is a purchase prompt: never inside the phone app (lib/billingMode.js)
  const sellsHere = useBillingMode() === 'web'
  if (!sellsHere) return null

  if (subscription?.status === 'trialing') {
    const when = convertDate(subscription.current_period_end)
    return (
      <Link to="/settings?section=billing" className={styles.banner}>
        <span>{when ? `Your trial runs until ${when}, then your plan starts. Nothing is charged before that.` : 'You are on a trial with a card on file. Nothing is charged until it ends.'}</span>
        <b>Manage in Settings</b>
      </Link>
    )
  }

  if (!trial || !trial.active) return null

  const n = trial.days_left
  return (
    <Link to="/pricing" className={styles.banner}>
      <span>{n} {n === 1 ? 'day' : 'days'} left in your trial.</span>
      <b>Keep everything for $200 a month</b>
    </Link>
  )
}
