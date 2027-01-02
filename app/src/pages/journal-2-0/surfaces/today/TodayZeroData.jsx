/**
 * Today for a member with no trades yet: three ways to bring them in, a row each. The page owns the windows; this only calls
 * `onImport` and `onLogTrade`. `TodayZeroCompact` is the same in one short card that can be closed: on a phone or a tablet,
 * and above a board.
 */
import { Link } from 'react-router-dom'
import UIcon from '../../../../components/ui/UIcon'
import p from '../../components/pageParts.module.css'
import s from './leads.module.css'

const CONNECTIONS = '/settings?section=connections'

export default function TodayZeroData({ onImport, onLogTrade }) {
  return (
    <section className={p.card} data-testid="today-zero-data" aria-label="Get started">
      <h2 className={p.title}>Bring your trades in</h2>
      <ul className={p.rows}>
        <li className={s.way}>
          <span><b>Connect your broker</b>Every trade, position and balance comes in by itself.</span>
          <Link to={CONNECTIONS} className={p.btn}>Connect broker</Link>
        </li>
        <li className={s.way}>
          <span><b>Import a file</b>A CSV from TradeZella, Tradervue, TraderSync or any broker.</span>
          <button type="button" className={p.btn} onClick={onImport}>Import CSV</button>
        </li>
        <li className={s.way}>
          <span><b>Log a trade yourself</b>One is enough to start.</span>
          <button type="button" className={`${p.btn} ${s.main}`} onClick={onLogTrade}>Log a trade</button>
        </li>
      </ul>
    </section>
  )
}

// ── Compact onboarding (touch tiers, Lane L3 / D25, 2026-12-20) ───────────────
// On a phone or tablet (and in the iPhone / iPad app) the three ways above filled the whole first screen of
// the Journal for a member with no trades, even one who already writes notes. Here it is ONE short card: a line,
// the same three doors as buttons, and a close button. Closing it writes ONBOARDING_DISMISSED_PREF (a server
// preference, so it stays closed on every device) and it never shows again; the Journal's notes stay in view.

/** The server preference that remembers the member closed the getting-started card ('1' once closed). */
export const ONBOARDING_DISMISSED_PREF = 'journal_onboarding_dismissed'   // TodaySurface writes it as a literal (usePreferences.additionsOnly rail)

/** True when the preferences say the member closed the getting-started card. */
export function onboardingDismissed(prefs) {
  const v = prefs?.[ONBOARDING_DISMISSED_PREF]
  return v === '1' || v === 1 || v === true || v === 'true'
}

/** `logMenu`: "Log a trade" opens a menu (on a board), not a window. */
export function TodayZeroCompact({ onImport, onLogTrade, onDismiss, logMenu = false }) {
  return (
    <section className={`${p.card} ${s.short}`} data-testid="today-zero-compact" aria-label="Get started">
      <h2 className={p.title}>Bring your trades in</h2>
      <div className={p.btns}>
        <Link to={CONNECTIONS} className={p.btn}>Connect broker</Link>
        <button type="button" className={p.btn} onClick={onImport}>Import CSV</button>
        <button type="button" className={`${p.btn} ${s.main}`} onClick={onLogTrade} aria-haspopup={logMenu ? 'menu' : undefined}>Log a trade</button>
      </div>
      <button type="button" className={p.act} onClick={onDismiss} aria-label="Close getting started" title="Close">
        <UIcon name="x" size={14} gold={false} />
      </button>
    </section>
  )
}
