// X-17 (U-COPY-01), 2026-10-10: the Settings billing card for anyone who is NOT on a Pro
// subscription. It used to say "Free Plan" and list six pages "you have", which contradicts
// D-010 / TERM-081 ("Everything is paywall"): FREE_PAGES is [] (constants/freePages.js) and
// AuthGuard sends every member without paid access to UPGRADE_PATH, Settings included.
//
// So who actually reaches this card? Only someone AuthContext.isPaid admits without plan 'pro':
//   * an admin (role) with no subscription;
//   * a 'premium' or 'lifetime' plan;
//   * a member in the account-age full-access trial (`trial.active`, server `trial_status`).
// Each gets the true sentence for their case. The last branch (no access at all) cannot be
// reached through AuthGuard today; it still says the paid-only truth rather than "Free Plan".
import styles from '../Settings.module.css'
import { useBillingMode } from '../../lib/billingMode'
import { SetRow } from './SettingsKit'
import UIcon from '../../components/ui/UIcon'

const PRO_PRICE = '$200/mo'

const PRO_INCLUDES = [
  'Morning Wire: the daily pre-market brief and top picks',
  'Screener and Patterns: the setup scanner and pattern engine',
  'UCT 20 leadership, Theme Tracker and the UCT Terminal',
  'Research dossiers: fundamentals, analyst and ownership depth',
  'Compass: AI coaching, voice and pre-trade verdicts',
]

/** Which honest state a non-Pro account is in. Exported for the rail. */
export function planAccessState({ user, plan, trial }) {
  if (trial?.active) return 'trial'
  if (plan === 'premium' || plan === 'lifetime') return plan
  if (user?.role === 'admin') return 'admin'
  return 'none'
}

export default function PlanAccess({ user, plan, trial, onSubscribe }) {
  const state = planAccessState({ user, plan, trial })
  // inside the phone app (lib/billingMode.js): the true state, never a price or a subscribe button
  const sellsHere = useBillingMode() === 'web'
  const price = sellsHere ? ` (${PRO_PRICE})` : ''
  const days = Math.max(0, Number(trial?.days_left) || 0)

  const head = {
    trial: 'Full-access trial',
    premium: 'Premium plan',
    lifetime: 'Lifetime plan',
    admin: 'Admin access',
    none: 'No active plan',
  }[state]

  const body = {
    trial: `Every page is open while your trial runs: ${days} day${days === 1 ? '' : 's'} left. `
      + (sellsHere ? `UCT Intelligence has no free tier, so access ends with the trial unless you subscribe to Pro${price}.` : ''),
    premium: 'Your plan opens every page of UCT Intelligence.',
    lifetime: 'Your plan opens every page of UCT Intelligence, with nothing more to pay.',
    // in the phone apps no plan is named and nothing is offered (App Store 3.1.1 / 3.1.3(b), owner decision 2026-12-22)
    admin: sellsHere ? `Admins see every page. Members reach them with a Pro subscription${price}; there is no free tier.`
      : 'Admins see every page.',
    none: sellsHere ? `UCT Intelligence has no free tier: every page is part of Pro${price}.`
      : 'This account has no access to UCT Intelligence yet.',
  }[state]

  const offerPro = sellsHere && (state === 'trial' || state === 'none')

  return (
    <div data-testid="settings-plan-access" data-state={state}>
      <div className={styles.planHeader}>
        <span className={state === 'none' ? styles.freeDot : styles.activeDot} />
        <span className={styles.planTitle}>{head}</span>
      </div>
      <p className={styles.hint} style={{ margin: '8px 0 10px' }}>{body}</p>
      {offerPro && (
        <>
          <p className={styles.hint} style={{ margin: '0 0 6px' }}>Pro includes:</p>
          <ul className={styles.proList}>
            {PRO_INCLUDES.map((line) => <li key={line}>{line}</li>)}
          </ul>
          <button type="button" className={styles.btnPro} onClick={onSubscribe}>
            Subscribe to Pro ({PRO_PRICE})
          </button>
        </>
      )}
    </div>
  )
}

/**
 * The Settings plan card for a Pro (or complimentary) account.
 *
 * ⛔ INSIDE THE PHONE APPS (billingMode() !== 'web') THIS IS ACCOUNT INFORMATION ONLY: the plan's name, its status
 * and the renewal or end date. No price, no "Manage billing", no change-plan or upgrade control, no link that leads
 * to a purchase page, and no sentence about paying or plan changes elsewhere (App Store 3.1.1 / 3.1.3; owner
 * decision 2026-12-22, Lane E2). The website and the desktop app keep the price and the Stripe billing button.
 * PlanAccess.test.jsx renders both modes.
 */
export function ProPlan({ isComped = false, isCanceling = false, renewsOn = null, renewalDays = null, onManageBilling, billingLoading = false }) {
  const sellsHere = useBillingMode() === 'web'
  return (
    <div data-testid="settings-pro-plan">
      <div className={styles.planHeader}>
        <span className={styles.activeDot} />
        <span className={styles.planTitle}>{isComped ? 'Pro, complimentary' : 'Pro'}</span>
        {!isComped && sellsHere && <span className={styles.planPrice}>$200 a month</span>}
        <span className={`${styles.statusPill} ${
          isCanceling ? styles.statusCanceling :
          isComped ? styles.statusComped :
          styles.statusActive
        }`} style={{ marginLeft: 'auto' }}>
          {isCanceling ? 'Canceling' : isComped ? 'Comped' : 'Active'}
        </span>
      </div>

      {!isComped && (
        <div className={styles.subDetails}>
          {renewsOn && (
            <SetRow
              label={isCanceling ? 'Access ends' : 'Renews'}
              hint={isCanceling ? 'You keep everything until then.' : sellsHere ? 'Billed monthly.' : undefined}
            >
              <span style={{ fontSize: 13.5, color: 'var(--set-bright)' }}>{renewsOn}</span>
              {renewalDays != null && renewalDays >= 0 && (
                <span className={styles.daysTag}>{renewalDays === 0 ? 'today' : `in ${renewalDays} day${renewalDays === 1 ? '' : 's'}`}</span>
              )}
            </SetRow>
          )}
          {sellsHere && (
            <SetRow label="Payment and invoices" hint="Change your card, download invoices or cancel, on Stripe.">
              <button type="button" className={styles.btn} onClick={onManageBilling} disabled={billingLoading}>
                {billingLoading ? 'Opening…' : 'Manage billing'}
                {!billingLoading && <UIcon name="popOut" size={12} gold={false} />}
              </button>
            </SetRow>
          )}
        </div>
      )}
    </div>
  )
}
