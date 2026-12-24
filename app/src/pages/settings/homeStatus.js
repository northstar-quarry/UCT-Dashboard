// What each tile on the Settings home says (owner's pick B, 2026-12-06): the current value of the area's key settings,
// read from what the page already has (auth, preferences, the 2FA status, the browser's notification permission).
// Never a promotion: "Needs you" lists only things that are actually off or broken, each one click from its fix.
import { APP_THEMES, isUctTheme, uctThemeId } from '../../styles/appThemes'
import { ALERT_SOUNDS } from '../../utils/alertSound'
import { planAccessState } from './PlanAccess'

const BASE_THEME = { oled: 'OLED Black', dark: 'Classic Dark', light: 'Light', auto: 'System' }
const TF = { 5: '5 min', 30: '30 min', 60: '1 hr', D: 'Daily', W: 'Weekly' }
const DIGEST = { off: 'Digest off', daily: 'Digest daily, 5 PM ET', weekly: 'Digest Fridays' }

// The digest preference is stored as JSON ({"frequency": "daily"}), never a bare word: reading it as a key always missed.
export function digestFrequency(raw) {
  if (!raw) return 'off'
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw
    return (v && typeof v === 'object' ? v.frequency : v) || 'off'
  } catch { return DIGEST[raw] ? raw : 'off' }
}

export function themeName(v) {
  if (BASE_THEME[v]) return BASE_THEME[v]
  const t = isUctTheme(v) ? APP_THEMES.find((x) => x.id === uctThemeId(v)) : null
  return t ? t.name : 'OLED Black'
}

// The plan line says what the member can actually open, from the same reader as the Plan and billing card
// (planAccessState), so an admin reads "Admin access" here too, never "Free".
function planLine({ user, plan, trial }) {
  const state = planAccessState({ user, plan, trial })
  if (state === 'trial') {
    const d = Math.max(0, Number(trial?.days_left) || 0)
    return `Trial, ${d} day${d === 1 ? '' : 's'} left`
  }
  if (plan === 'pro' && state === 'none') return 'Pro'
  return { premium: 'Premium', lifetime: 'Lifetime', admin: 'Admin access', none: 'No active plan' }[state]
}

function renewLine(sub) {
  if (!sub?.current_period_end) return null
  const d = new Date(sub.current_period_end)
  if (Number.isNaN(d.getTime())) return null
  const when = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  return sub.status === 'canceled' ? `Ends ${when}` : `Renews ${when}`
}

/** { [sectionId]: string[] } — two short lines per tile. */
export function homeStatus({ user, plan, trial, subscription, prefs = {}, twoFactor, push, sells = true }) {
  const sound = prefs.alert_sound === 'off'
    ? 'Sound off'
    : `Sound: ${ALERT_SOUNDS.find((s) => s.key === prefs.alert_sound_type)?.label || 'Chime'}`
  const pushLine = push === 'granted' ? 'Alerts allowed on this browser'
    : push === 'denied' ? 'Blocked in this browser' : push === 'default' ? 'Not yet allowed on this browser' : 'In-app alerts'
  return {
    account: [
      twoFactor === true ? 'Two-factor on' : twoFactor === false ? 'Two-factor off' : 'Profile, password, sign-in',
      user?.email_verified === false ? 'Email not verified' : 'Signed-in devices',
    ],
    // inside the phone apps there are no invoices or referral rewards to point at (lib/billingMode.js)
    billing: [planLine({ user, plan, trial }), renewLine(subscription) || (sells ? 'Invoices and referrals' : 'AI allowance')],
    notifications: [sound, pushLine],
    privacy: ['Download your data', 'Backup and restore'],
    appearance: [themeName(prefs.theme_choice || prefs.theme || 'oled'), `${APP_THEMES.length + 3} themes`],
    charts: [`Opens on ${TF[prefs.default_chart_tf] || 'Daily'}`, 'Colours, volume, speed'],
    alerts: ['Indicator alerts, filing watches', DIGEST[digestFrequency(prefs.watchlist_digest)] || 'Watchlist digest'],
    compass: ['Voice and speed', 'What it remembers'],
    study: ['Daily goal and reminder', 'Notebook memory'],
    connections: ['Brokers and note apps', 'Browser capture'],
  }
}

/** The few things worth fixing, each with the page (and card) that fixes it. Unknown states are never reported. */
export function needsYou({ user, twoFactor, push }) {
  const out = []
  if (user?.email_verified === false) {
    out.push({ id: 'email', title: 'Your email is not verified', detail: 'Verify it so you can reset your password', section: 'account', card: 'profile', action: 'Verify' })
  }
  if (twoFactor === false) {
    out.push({ id: '2fa', title: 'Two-factor sign-in is off', detail: 'One code on sign-in keeps the account yours', section: 'account', card: 'twoFactor', action: 'Turn on' })
  }
  if (push === 'default') {
    out.push({ id: 'push', title: 'Alerts are not allowed on this browser', detail: 'They only show while UCT is open', section: 'notifications', card: 'notifications', action: 'Allow', ask: 'notifications' })
  }
  return out
}
