// app/src/components/mobile/MoreSheetHost.jsx — what the shell mounts for the More menu (UX audit 2026-12-27, finding 4).
//
// The full menu (MoreSheet.jsx) is a lazy door, warmed while the phone is idle (lib/idleWarm.js) and on the More tab's
// press. A tap that beat that load drew NOTHING until the chunk arrived (first open measured 3.8 s and 4.0 s), and
// with no chunk to arrive (offline; Save-Data or 2g, where the idle warm never runs) More looked dead. Such an opening
// now draws the INSTANT menu below in the same commit: the same rows (moreNav.js, one list for both), in the same
// sheet and the same styles. The next opening, with the door loaded, is the full menu (profile, unread counts,
// Website, Sign out).
//
// ⛔ The choice is made ONCE per opening and is held HERE, never in Layout.jsx (pages/charts/ChartsDeskHost.test.jsx
// counts the shell's state): a sheet on screen is never swapped for another under the member's thumb.
// ⛔ This file is in the entry chunk. Everything it imports is already there (NavBar.jsx, MobileNav.jsx, AppTabBar.jsx);
// add nothing heavier. Rail: components/Layout.moreSheetLazy.test.jsx.
import { Suspense, useContext, useMemo, useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import useSWR from 'swr'
import { AuthContext } from '../../context/AuthContext'
import { DoorBoundary, DoorBody } from '../lazyDoor'
import { moreDoor } from './moreSheetDoor'
import Sheet from './Sheet'
import UIcon from '../ui/UIcon'
import styles from './MoreSheet.module.css'
import { FREE_PAGES } from '../../constants/freePages'
import { useBillingMode } from '../../lib/billingMode'
import { useTerminalNavPath } from '../../pages/terminal/TerminalRoutes'
import { TERMINAL_PATH } from '../../pages/terminal/terminalGate'
import { openFeedback, openReport, feedbackMenuMounted } from '../feedbackDoor'
import { NEW_TICKET_HREF } from '../helpAnchors'
import { NAV_SECTIONS } from './moreNav'

const CLOSED = Object.freeze({ open: false, instant: false })

export default function MoreSheetHost({ open, onClose, door = moreDoor }) {
  const { isPaid } = useContext(AuthContext) || {}
  const sells = useBillingMode() === 'web'
  // A free member inside the phone app has no row the instant menu could draw (a locked tool is left out there): that
  // opening waits for the full menu, as before, whose Sign out is their one row.
  const hasRows = !!isPaid || sells
  const [pick, setPick] = useState(CLOSED)
  // adjusted in render, so the opening's first commit already holds its choice
  if (pick.open !== open) setPick(open ? { open, instant: hasRows && !door.loaded() } : CLOSED)
  if (open && pick.instant) return <InstantMenu onClose={onClose} />
  // Closed and never loaded, the door is not rendered at all; once loaded it stays mounted (closed, it draws nothing),
  // so the next opening resolves in the same frame.
  if (!open && !door.loaded()) return null
  return (
    <DoorBoundary door={door} fallback={() => null}>
      <Suspense fallback={null}><DoorBody door={door} open={open} onClose={onClose} /></Suspense>
    </DoorBoundary>
  )
}

/** The menu's rows and its two footer buttons, drawn from the shell. Mounted only for an opening that beat the door. */
function InstantMenu({ onClose }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { user, isPaid } = useContext(AuthContext) || {}
  const showAll = !!isPaid
  const sells = useBillingMode() === 'web'
  const terminalNavPath = useTerminalNavPath()
  // Community is dark until COMMUNITY_ENABLED. Read from the answer the tab bar already holds (AppTabBar.jsx, the same
  // key): no fetcher and no request of its own, so this menu never waits on the network.
  const { data: communityStatus } = useSWR(user ? '/api/community/status' : null, null, { revalidateOnMount: false })
  // What had focus as the menu opened (this mounts in the render that opens it, before the sheet takes focus).
  const openedFrom = useMemo(() => (typeof document !== 'undefined' ? document.activeElement : null), [])
  const menuOpener = () => (openedFrom && openedFrom !== document.body && openedFrom.isConnected
    ? openedFrom
    : document.querySelector('[data-app-tabbar] [data-tab="more"]'))
  const go = (to) => { onClose?.(); navigate(to) }
  const isActive = (to) => pathname === to || pathname.startsWith(`${to}/`)
  const reportProblem = () => {
    const returnTo = menuOpener()
    onClose?.()
    if (feedbackMenuMounted()) openReport({ kind: 'problem', returnTo })
    else navigate(NEW_TICKET_HREF)
  }
  const openHelp = () => {
    const returnTo = menuOpener()
    onClose?.()
    if (feedbackMenuMounted()) openFeedback('menu', returnTo)
    else navigate('/support')
  }
  const row = (key, label, icon, to, locked = false) => (
    <button
      key={key}
      type="button"
      className={`${styles.item} ${isActive(key) ? styles.active : ''} ${locked ? styles.locked : ''}`}
      aria-current={isActive(key) ? 'page' : undefined}
      aria-label={locked ? `${label} — unlock with Pro` : undefined}
      data-prefetch-route={locked || key === '/admin' || key === '/settings' ? undefined : key}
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
  const isAdmin = user?.role === 'admin'
  return (
    <Sheet open onClose={onClose} variant="bottom-sheet" title="Menu" footer={footer}>
      <div className={styles.list} data-more-instant="">
        {NAV_SECTIONS.map((section) => {
          // the full menu's own two filters (MoreSheet.jsx): Community's dark launch, and no locked row where nothing sells
          const items = section.items
            .filter((l) => l.to !== '/community' || communityStatus?.enabled)
            .filter((l) => sells || showAll || FREE_PAGES.includes(l.to))
          if (!items.length) return null
          return (
            <div key={section.label} className={styles.section}>
              <div className={styles.sectionLabel}>{section.label}</div>
              {items.map((l) => {
                const locked = !showAll && !FREE_PAGES.includes(l.to)
                return row(l.to, l.label, l.icon, locked ? '/subscribe' : l.to === TERMINAL_PATH ? terminalNavPath : `${l.to}${l.search || ''}`, locked)
              })}
            </div>
          )
        })}
        {(isAdmin || showAll || sells) && (
          <div className={styles.section}>
            <div className={styles.sectionLabel}>Account</div>
            {isAdmin && row('/admin', 'Admin', 'shield', '/admin')}
            {(showAll || sells) && row('/settings', 'Settings', 'gear', showAll ? '/settings' : '/subscribe', !showAll)}
          </div>
        )}
      </div>
    </Sheet>
  )
}
