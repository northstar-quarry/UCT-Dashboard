import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import useSWR from 'swr'
import { useAuth } from '../../context/AuthContext'
import Sheet from './Sheet'
import UIcon from '../ui/UIcon'
import styles from './MoreSheet.module.css'
import uctLogo from '../intro/assets/compass-mark.webp'
import { FREE_PAGES } from '../../constants/freePages'
import { useTerminalNavPath } from '../../pages/terminal/TerminalRoutes'
import { TERMINAL_PATH } from '../../pages/terminal/terminalGate'
import useSupportUnread from '../../hooks/useSupportUnread'
import { openFeedback, openReport, feedbackMenuMounted } from '../feedbackDoor'
import { NEW_TICKET_HREF } from '../helpAnchors'
import { PurchaseSurface, useBillingMode } from '../../lib/billingMode'

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => (r.ok ? r.json() : null))

// The single comprehensive mobile directory. Opened by the tab bar's "More" tab (2026-12-19; the
// top-bar menu button is gone) — one menu, branded icons (never emoji).
export const NAV_SECTIONS = [
  {
    label: 'Core',
    items: [
      // ⚰️ Dashboard hidden (owner 2026-11-11) — /dashboard redirects to /charts.
      // ⭐ Today (2026-12-19): the member's own dashboard, the phone and tablet home (pages/today/Today.jsx).
      { to: '/today', label: 'Today', icon: 'dashboard' },
      // Lane AL (top-tier audit round 3, #3): the alert center, one tap from the menu (the bell was its only door).
      { to: '/alerts', label: 'My alerts', icon: 'bell' },
      { to: '/morning-wire', label: 'Morning Wire', icon: 'wire' },
      { to: '/uct-20', label: 'UCT 20', icon: 'star' },
    ],
  },
  {
    label: 'Markets',
    items: [
      { to: '/breadth', label: 'Breadth', icon: 'breadth' },
      { to: '/options-flow', label: 'Options Flow', icon: 'flow' },
      { to: '/flow-scoreboard', label: 'Flow Record', icon: 'star' },
      { to: '/live-massive', label: 'Live Flow', icon: 'bolt' },
      // QA pass 1 (2026-12-20): every desktop rail entry has a door here too (NavBar.jsx NAV_ITEMS); these two were
      // reachable on the desktop only. MoreSheet.test.jsx holds the two lists equal.
      { to: '/catalysts/history', label: 'Catalysts History', icon: 'clock' },
    ],
  },
  {
    label: 'Research',
    items: [
      { to: '/charts', label: 'Charts', icon: 'chart' },
      { to: '/ai-search', label: 'AI Search', icon: 'search' },
      { to: '/screener', label: 'Screener', icon: 'screener' },
      { to: '/terminal', label: 'UCT Terminal', icon: 'calendar' },
    ],
  },
  {
    label: 'Trading',
    items: [
      { to: '/model-book', label: 'Model Book', icon: 'book' },
      { to: '/desk', label: 'The Desk', icon: 'desk' },
      { to: '/journal', label: 'Journal', icon: 'journal' },
      { to: '/portfolio-heat', label: 'Portfolio Risk', icon: 'shield' },
      { to: '/community', label: 'Community', icon: 'community' },
    ],
  },
  {
    label: 'Help',
    items: [
      // ⭐ THE VOCABULARY A MEMBER BUILDS INDICATORS WITH. Reachable ONLY by
      // typing the URL until this entry existed — and a page a member has to
      // already know about is not a reference. `/formulas/reference` is derived
      // wholly from the engine's manifest, so it can never be out of date.
      { to: '/formulas/reference', label: 'Formula reference', icon: 'library' },
      // ⭐⭐ AND WHAT OTHER MEMBERS PUBLISHED. A library nobody can find is
      // the same defect as a reference nobody can find, one shelf over — and
      // worse, because an empty-looking library reads as "nobody uses this"
      // rather than "you have not found the door".
      { to: '/formulas/library', label: 'Formula library', icon: 'book' },
      // Support has no row here (Release 2, 2026-12-23): the sheet's two footer buttons are its doors.
    ],
  },
]

const WEBSITE_URL = 'https://whop.com/uncharted/uncharted'

// Every row draws the same leading icon and trailing chevron: one helper each (the menu ships in the first-open bundle).
export const SIGN_OUT_ARM_MS = 4000
const lead = (name) => <span className={styles.icon} aria-hidden="true"><UIcon name={name} size={20} /></span>
const trail = (name = 'chevronRight') => <span className={styles.chev} aria-hidden="true"><UIcon name={name} size={16} /></span>

export default function MoreSheet({ open, onClose }) {
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const { user, plan, isPaid, logout } = useAuth()
  // Sign out (top-tier audit #14): the menu's last row. Two taps, so a thumb brushing the bottom of the sheet never
  // signs a member out (in the phone app that also drops the saved sign-in): the first tap arms it for SIGN_OUT_ARM_MS.
  const [signOutArmed, setSignOutArmed] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const armTimer = useRef(null)
  useEffect(() => { if (!open) setSignOutArmed(false) }, [open])
  useEffect(() => () => clearTimeout(armTimer.current), [])
  const isAdmin = user?.role === 'admin'
  const showAll = isPaid  // admin + pro/premium/lifetime (AuthContext single source)
  // Where the client may not sell (the phone apps) a locked row is LEFT OUT: no row, no lock, no plan name (App Store
  // 3.1.1 / 3.1.3(b); owner decision 2026-12-22, superseding QA pass 2's "Not included" row). The web keeps its locks.
  const sells = useBillingMode() === 'web'
  const lockNote = 'unlock with Pro'

  const { data: pending } = useSWR(
    open && user ? '/api/voice/insights/pending' : null,
    fetcher,
    { refreshInterval: 30_000 },
  )
  const compassUnread = pending?.insights?.length || 0
  const supportUnread = useSupportUnread(Boolean(open && user))

  // Dark launch: hide the Community item until COMMUNITY_ENABLED is on
  // (mirrors the NavBar gate).
  const { data: communityStatus } = useSWR(
    open && user ? '/api/community/status' : null,
    fetcher,
    { refreshInterval: 120_000 },
  )
  // V19: the UCT Terminal entry honours "keep classic calendar" (TerminalRoutes.jsx).
  const terminalNavPath = useTerminalNavPath()
  // What had focus as the menu opened: the control that opened it. Read in the render that opens it, before focus
  // moves into the menu (Sheet.jsx reads its own opener the same way).
  const openedFrom = useMemo(() => (open && typeof document !== 'undefined' ? document.activeElement : null), [open])

  if (!open) return null
  const go = (to) => { onClose?.(); navigate(to) }
  const signOut = async () => {
    if (signingOut) return
    if (!signOutArmed) {
      setSignOutArmed(true)
      clearTimeout(armTimer.current)
      armTimer.current = setTimeout(() => setSignOutArmed(false), SIGN_OUT_ARM_MS)
      return
    }
    clearTimeout(armTimer.current)
    setSigningOut(true)
    try { await logout?.() } finally {
      onClose?.()
      navigate('/login', { replace: true })   // the same landing as Settings > Sign out
    }
  }
  const isActive = (to) => pathname === to || pathname.startsWith(`${to}/`)

  // In the phone apps no plan is named (an admin still reads "Admin": a role, not something sold).
  const planLabel = isAdmin ? 'Admin'
    : !sells ? null
    : isPaid ? (plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : 'Pro')
    : 'Free'

  // The sheet's footer (Release 2 spec B7b): exactly two buttons, always in reach of a thumb however far the list has
  // scrolled. The menu closes first; the door then opens the panel or the Help menu on the next frame, over the page.
  // With no Help host on the page (outside Layout) each falls back to the Support page.
  // Each hands the door this menu's OWN opener as `returnTo`: these two buttons are gone once the menu closes, so
  // without it closing the panel or the Help menu left focus on nothing. That is the control that had focus as the
  // menu opened; where focus says nothing (iOS Safari does not focus a tapped button) it is the tab bar's More button.
  const menuOpener = () => {
    const el = openedFrom
    if (el && el !== document.body && el.isConnected) return el
    return document.querySelector('[data-app-tabbar] [data-tab="more"]')
  }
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
  const footer = (
    <div className={styles.footer} data-more-footer="">
      <button type="button" className={`${styles.footBtn} ${styles.footBtnMain}`} data-more-report="" onClick={reportProblem}>
        Report a problem
      </button>
      <button
        type="button"
        className={styles.footBtn}
        data-more-help=""
        aria-label={supportUnread > 0 ? `Help, ${supportUnread} new ${supportUnread === 1 ? 'reply' : 'replies'}` : undefined}
        onClick={openHelp}
      >
        <UIcon name="help" size={18} gold={false} />
        Help
        {supportUnread > 0 && (
          <span className={styles.badge} data-support-unread="" aria-hidden="true">{supportUnread > 9 ? '9+' : supportUnread}</span>
        )}
      </button>
    </div>
  )

  return (
    <Sheet open onClose={onClose} variant="bottom-sheet" title="Menu" footer={footer}>
      {/* Identity header */}
      <div className={styles.profile}>
        <div className={styles.avatar}>
          {/* QA pass 1 (2026-12-20): the initial is always drawn and the photo sits ON it. With no upload
              /api/auth/avatar/{id} answers a transparent placeholder (never an error), so the old onError swap never
              fired and the menu showed an empty circle. A real photo covers the initial. */}
          <span className={styles.avatarInitials}>
            {(user?.display_name || user?.email || '?')[0].toUpperCase()}
          </span>
          {user?.id ? <img src={`/api/auth/avatar/${user.id}`} alt="" className={styles.avatarImg} /> : null}
        </div>
        <div className={styles.profileText}>
          <span className={styles.profileName}>{user?.display_name || user?.email || 'Guest'}</span>
          <span className={styles.profilePlan}>
            <img className={styles.profileBrand} src={uctLogo} alt="" aria-hidden="true" />
            {planLabel ? `UCT Intelligence · ${planLabel}` : 'UCT Intelligence'}
          </span>
        </div>
      </div>

      <div className={styles.list}>
        {NAV_SECTIONS.map((section) => {
          // On the web, show every tool: paid ones a free user can't open are dimmed + locked and route to the upgrade
          // page instead of being hidden. In the phone apps a locked tool is left out, and a section with none left too.
          const items = section.items
            .filter((l) => l.to !== '/community' || communityStatus?.enabled)
            .filter((l) => sells || showAll || FREE_PAGES.includes(l.to))
          if (!items.length) return null
          return (
            <div key={section.label} className={styles.section}>
              <div className={styles.sectionLabel}>{section.label}</div>
              {items.map((l) => {
                const locked = !showAll && !FREE_PAGES.includes(l.to)
                return (
                  <button
                    key={l.to}
                    type="button"
                    className={`${styles.item} ${isActive(l.to) ? styles.active : ''} ${locked ? styles.locked : ''}`}
                    aria-current={isActive(l.to) ? 'page' : undefined}
                    aria-label={locked ? `${l.label} — ${lockNote}` : undefined}
                    data-prefetch-route={locked ? undefined : l.to /* the press warms the page's code (routePrefetch.js) */}
                    onClick={() => go(locked ? '/subscribe' : l.to === TERMINAL_PATH ? terminalNavPath : `${l.to}${l.search || ''}`)}
                  >
                    {lead(l.icon)}
                    <span className={styles.itemLabel}>{l.label}</span>
                    {!locked && l.to === '/journal' && compassUnread > 0 && (
                      <span className={styles.badge}>{compassUnread > 9 ? '9+' : compassUnread}</span>
                    )}
                    {trail(locked ? 'lock' : 'chevronRight')}
                  </button>
                )
              })}
            </div>
          )
        })}

        {/* Account / footer */}
        <div className={styles.section}>
          <div className={styles.sectionLabel}>Account</div>
          {isAdmin && (
            <button
              type="button"
              className={`${styles.item} ${isActive('/admin') ? styles.active : ''}`}
              onClick={() => go('/admin')}
            >
              {lead("shield")}
              <span className={styles.itemLabel}>Admin</span>
              {trail()}
            </button>
          )}
          {(showAll || sells) && (
            <button
              type="button"
              className={`${styles.item} ${isActive('/settings') ? styles.active : ''} ${!showAll ? styles.locked : ''}`}
              aria-label={!showAll ? `Settings — ${lockNote}` : undefined}
              onClick={() => go(showAll ? '/settings' : '/subscribe')}
            >
              {lead("gear")}
              <span className={styles.itemLabel}>Settings</span>
              {trail(showAll ? 'chevronRight' : 'lock')}
            </button>
          )}
          {/* Whop (the live trading group, a separate product) is never linked inside the phone app */}
          <PurchaseSurface>
            <a
              href={WEBSITE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className={styles.item}
              onClick={() => onClose?.()}
            >
              {lead("globe")}
              <span className={styles.itemLabel}>Website</span>
              {trail()}
            </a>
          </PurchaseSurface>
          {user && (
            <button
              type="button"
              className={`${styles.item} ${signOutArmed ? styles.signOutArmed : ''}`}
              data-sign-out={signOutArmed ? 'armed' : 'idle'}
              aria-busy={signingOut || undefined}
              onClick={signOut}
            >
              {lead('unlock')}
              <span className={styles.itemLabel}>
                {signingOut ? 'Signing out…' : signOutArmed ? 'Tap again to sign out' : 'Sign out'}
              </span>
            </button>
          )}
        </div>
      </div>
    </Sheet>
  )
}
