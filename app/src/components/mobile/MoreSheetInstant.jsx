// app/src/components/mobile/MoreSheetInstant.jsx — the More menu drawn from the SHELL (UX audit 2026-12-27, finding 4).
//
// The full menu (MoreSheet.jsx) is a lazy door, warmed while the phone is idle (lib/idleWarm.js) and on the More
// tab's press. A tap that beats the warm (the first seconds after a cold start, Save-Data or 2g, where the idle warm
// never runs) used to draw NOTHING until the chunk arrived, and a chunk a deploy had deleted never arrived: More looked
// dead. This draws the same rows (moreNav.js, one list for both) at once, in the same sheet and the same styles; the
// next opening, with the door loaded, is the full menu (profile, badges, Sign out). Layout.jsx picks one per opening,
// so a sheet is never swapped for another while it is on screen.
import { useNavigate, useLocation } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import Sheet from './Sheet'
import UIcon from '../ui/UIcon'
import styles from './MoreSheet.module.css'
import { useBillingMode } from '../../lib/billingMode'
import { useTerminalNavPath } from '../../pages/terminal/TerminalRoutes'
import { TERMINAL_PATH } from '../../pages/terminal/terminalGate'
import { openFeedback, openReport, feedbackMenuMounted } from '../feedbackDoor'
import { NEW_TICKET_HREF } from '../helpAnchors'
import { NAV_SECTIONS, menuItems, isLockedItem } from './moreNav'

export default function MoreSheetInstant({ open, onClose }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { user, isPaid } = useAuth()
  const sells = useBillingMode() === 'web'
  const terminalNavPath = useTerminalNavPath()
  if (!open) return null
  const showAll = isPaid
  const go = (to) => { onClose?.(); navigate(to) }
  const isActive = (to) => pathname === to || pathname.startsWith(`${to}/`)
  const opener = () => document.querySelector('[data-app-tabbar] [data-tab="more"]')
  const reportProblem = () => {
    const returnTo = opener()
    onClose?.()
    if (feedbackMenuMounted()) openReport({ kind: 'problem', returnTo })
    else navigate(NEW_TICKET_HREF)
  }
  const openHelp = () => {
    const returnTo = opener()
    onClose?.()
    if (feedbackMenuMounted()) openFeedback('menu', returnTo)
    else navigate('/support')
  }
  const row = (key, label, icon, to, { locked = false, active = false } = {}) => (
    <button
      key={key}
      type="button"
      className={`${styles.item} ${active ? styles.active : ''} ${locked ? styles.locked : ''}`}
      aria-current={active ? 'page' : undefined}
      aria-label={locked ? `${label} — unlock with Pro` : undefined}
      data-prefetch-route={locked ? undefined : to}
      onClick={() => go(to)}
    >
      <span className={styles.icon} aria-hidden="true"><UIcon name={icon} size={20} /></span>
      <span className={styles.itemLabel}>{label}</span>
      <span className={styles.chev} aria-hidden="true"><UIcon name={locked ? 'lock' : 'chevronRight'} size={16} /></span>
    </button>
  )
  const footer = (
    <div className={styles.footer} data-more-footer="">
      <button type="button" className={`${styles.footBtn} ${styles.footBtnMain}`} data-more-report="" onClick={reportProblem}>
        Report a problem
      </button>
      <button type="button" className={styles.footBtn} data-more-help="" onClick={openHelp}>
        <UIcon name="help" size={18} gold={false} />
        Help
      </button>
    </div>
  )
  return (
    <Sheet open onClose={onClose} variant="bottom-sheet" title="Menu" footer={footer}>
      <div className={styles.list} data-more-instant="">
        {NAV_SECTIONS.map((section) => {
          // Community's status is read by the full menu; until then it is left out, as the full menu does on open
          const items = menuItems(section, { sells, showAll, communityEnabled: false })
          if (!items.length) return null
          return (
            <div key={section.label} className={styles.section}>
              <div className={styles.sectionLabel}>{section.label}</div>
              {items.map((l) => {
                const locked = isLockedItem(l, showAll)
                const to = locked ? '/subscribe' : l.to === TERMINAL_PATH ? terminalNavPath : `${l.to}${l.search || ''}`
                return row(l.to, l.label, l.icon, to, { locked, active: isActive(l.to) })
              })}
            </div>
          )
        })}
        {user && (
          <div className={styles.section}>
            <div className={styles.sectionLabel}>Account</div>
            {user.role === 'admin' && row('/admin', 'Admin', 'shield', '/admin', { active: isActive('/admin') })}
            {(showAll || sells) && row('/settings', 'Settings', 'gear', showAll ? '/settings' : '/subscribe', { locked: !showAll, active: isActive('/settings') })}
          </div>
        )}
      </div>
    </Sheet>
  )
}
