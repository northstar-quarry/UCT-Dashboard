// app/src/components/NavBar.jsx
import { useEffect, useMemo, useRef, useState } from 'react'
import { NavLink, Link, useLocation } from 'react-router-dom'
import useSWR from 'swr'
import { readCommunityEnabled, rememberCommunityEnabled } from '../lib/communityGateMemory'
import { useAuth } from '../context/AuthContext'
import UIcon from './ui/UIcon'
import { NAV_GROUPS } from './navGroups'
import { FREE_PAGES } from '../constants/freePages'
import { useTerminalNavPath } from '../pages/terminal/TerminalRoutes'
import { TERMINAL_PATH } from '../pages/terminal/terminalGate'
import styles from './NavBar.module.css'
import Mark3D from './brand/Mark3D'
import useRailOpenTurn from './brand/useRailOpenTurn'
import useSupportUnread from '../hooks/useSupportUnread'
import { openFeedback } from './feedbackDoor'
import { PurchaseSurface, useBillingMode } from '../lib/billingMode'

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => (r.ok ? r.json() : null))

// Exported so navGroups.test.js can verify every entry maps into exactly one
// NAV_GROUPS bucket, without restating this list a second time in the test.
// Order WITHIN each group is this array's relative order (GROUPED_NAV_ITEMS
// preserves it); which group an item lands in is navGroups.js. Grouped here
// with comments so the two read together.
export const NAV_ITEMS = [
  // HOME
  // ⭐ TERMINAL-NEXT GRADUATED (2026-10-07): the entry is the shell itself. A member the
  // `terminal-next` cohort does NOT admit (kill switch off) is sent from `/terminal` back to
  // `/calendar` by the shell's own gate (pages/terminal/TerminalRoutes.jsx `TerminalRoute`),
  // and an admitted member's old `/calendar` links still redirect into the shell
  // (`CalendarRoute`), so the entry stays lit on `/calendar` too. The route's measurement
  // (viewportLockedRoutes.test.js) is docs/notebook/proof/f5-r2-routes/routes-nav-terminal-*.json.
  // V19: a member who ticked "keep classic calendar" gets this entry pointed at `/calendar`
  // instead (`useTerminalNavPath`, applied in renderItem); `to` here stays the declared route.
  // ⭐ CHARTS IS THE HOME (owner 2026-11-11): first in the rail and the default landing page.
  { to: '/charts',       label: 'Charts',        icon: 'equity' },
  { to: '/breadth',      label: 'Breadth',       icon: 'breadth' },
  { to: '/terminal',     label: 'UCT Terminal',  icon: 'calendar', alsoActive: ['/calendar'] },
  { to: '/morning-wire', label: 'Morning Wire',  icon: 'wire' },
  // MARKETS
  // ⚰️ Dashboard HIDDEN (owner 2026-11-11): no entry here, and /dashboard redirects to
  // /charts (App.jsx). The page and its code are kept, to be brought back later.
  { to: '/ai-search',    label: 'AI Search',     icon: 'sparkle' },
  { to: '/uct-20',       label: 'UCT 20',        icon: 'star' },
  { to: '/screener',     label: 'Screener',      icon: 'screener' },
  { to: '/options-flow', label: 'Options Flow',  icon: 'flow' },
  { to: '/flow-scoreboard', label: 'Flow Record',  icon: 'flag' },
  { to: '/live-massive', label: 'Live Flow',     icon: 'bolt' },
  { to: '/catalysts/history', label: 'Catalysts History', icon: 'clock' },
  // CHARTS
  { to: '/model-book',   label: 'Model Book',    icon: 'book' },
  { to: '/formulas/reference', label: 'Formula Reference', icon: 'chart' },
  // JOURNAL
  { to: '/desk',         label: 'The Desk',      icon: 'desk' },
  { to: '/journal',      label: 'Journal',       icon: 'journal', pagesUnder: '/journal-2-0' },      // a trade's, a stock's and a day's own page: lit there, but no address by itself
  { to: '/portfolio-heat', label: 'Portfolio Risk', icon: 'shield' },
  { to: '/community',    label: 'Community',     icon: 'community' },
  { to: '/support',      label: 'Support',       icon: 'chat' },
]

const WEBSITE_URL = 'https://whop.com/uncharted/uncharted'

// The Help menu (components/help/HelpMenu.jsx, a lazy chunk) says when it opens and closes: a window CustomEvent,
// detail { open, returnTo }. ⛔ The name is spelled out here because this file is in the entry chunk and may not
// import from components/help (Release 2 spec E6); NavBar.test.jsx fires helpMenuRows.js's own HELP_MENU_EVENT at
// this rail, which is what holds the two equal.
const HELP_MENU_EVENT = 'uct:help-menu'
// The Help row's page: where its menu's "Your reports" and "Search help" land. The row is lit there.
const HELP_PAGE = '/support'

// Lane AL (top-tier audit round 3, #3): the rail's door to /alerts. The bell left this rail (owner request, below), so
// on a desktop or a landscape iPad the alert center had no way in. A footer row like Support, and deliberately NOT in
// NAV_ITEMS: the grouped list and its viewport measurement (viewportLockedRoutes.test.js) are unchanged.
// (UX audit 2026-12-27) ONE word per thing: "My alerts" is what the member SET (price + indicator alerts, this page);
// "Notifications" is what reached them (the bell's feed). The phone's More row, Today's card and the page say the same.
export const ALERTS_RAIL_ITEM = Object.freeze({ to: '/alerts', label: 'My alerts', icon: 'bell' })

// An entry whose surface also answers on another path (UCT Terminal: `/calendar` AND the
// shell at `/terminal`) stays lit there. Read off `window.location` inside NavLink's own
// className callback, which re-runs on every route change, rather than adding a
// `useLocation` import that every router-mocking NavBar test would have to grow.
// `item.to` is checked here too: a member who keeps the classic calendar has the entry
// pointed at `/calendar` (V19, `useTerminalNavPath`), and must still see it lit on `/terminal`.
function alsoActive(item) {
  if (typeof window === 'undefined') return false
  const p = window.location.pathname || ''
  if (item.pagesUnder && p.startsWith(`${item.pagesUnder}/`)) return true
  return Boolean(item.alsoActive) && [item.to, ...item.alsoActive].some((r) => p === r || p.startsWith(`${r}/`))
}

// Bucket NAV_ITEMS under the shared taxonomy's groups (./navGroups.js) —
// MobileTabBar's bottom tab bar groups the same routes, so the two surfaces
// derive from one authority instead of drifting the way desktop's flat
// 16-icon rail had from mobile's four labeled tabs. Each item keeps its
// original relative order WITHIN its group; an item whose `to` isn't listed
// in any group's `routes` falls into a headingless trailing bucket rather
// than silently vanishing.
const GROUPED_NAV_ITEMS = (() => {
  const byKey = new Map(NAV_GROUPS.map((g) => [g.key, { ...g, items: [] }]))
  const orphans = []
  for (const item of NAV_ITEMS) {
    const group = NAV_GROUPS.find((g) => g.routes.includes(item.to))
    if (group) byKey.get(group.key).items.push(item)
    else orphans.push(item)
  }
  const groups = NAV_GROUPS.map((g) => byKey.get(g.key))
  if (orphans.length) groups.push({ key: '_ungrouped', label: null, items: orphans })
  return groups
})()

export default function NavBar({ onOpenPalette }) {
  const { user, isPaid, plan } = useAuth()
  const isAdmin = user?.role === 'admin'
  const showAll = isPaid  // admin + pro/premium/lifetime (AuthContext single source)
  // Where the client may not sell (the iPad app's rail) a locked row is LEFT OUT: no row, no lock, no plan name (App
  // Store 3.1.1 / 3.1.3(b); owner decision 2026-12-22, superseding QA pass 2's "Not included" row). The web keeps its locks.
  const sells = useBillingMode() === 'web'
  const isLocked = (item) => !showAll && !FREE_PAGES.includes(item.to)
  const shown = (item) => sells || !isLocked(item)
  const lockProps = (label) => ({ to: '/subscribe', 'aria-label': `${label} — unlock with Pro` })
  // V19: the UCT Terminal entry honours "keep classic calendar" (TerminalRoutes.jsx).
  const terminalNavPath = useTerminalNavPath()

  // Account-card plan label (mirrors MoreSheet's identity header). In the phone apps no plan is named; an admin still
  // reads "Admin" (a role, not something sold).
  const planLabel = isAdmin
    ? 'Admin'
    : !sells
      ? null
    : isPaid
      ? (plan ? plan.charAt(0).toUpperCase() + plan.slice(1) : 'Pro')
      : 'Free'
  const accountName = user?.display_name || user?.email || 'Guest'
  const accountInitial = (user?.display_name || user?.email || '?')[0].toUpperCase()

  // P5-C unification: Compass unread count on the Journal nav link.
  // Polls /api/voice/insights/pending every 30s. Voice/Compass is paid-only
  // (mirrors GlobalVoiceGate's isPaid check), so only poll for paid users —
  // the badge is meaningless without voice access, and this was firing on
  // every page for every logged-in user otherwise. (2026-07-01 perf pass)
  const { data: pending } = useSWR(
    isPaid ? '/api/voice/insights/pending' : null,
    fetcher,
    { refreshInterval: 30_000 },
  )
  const compassUnread = pending?.insights?.length || 0

  // The Floor (community) — dark-launch gate + unread badge. Status poll is
  // cheap (2-min) and gates the nav item entirely while COMMUNITY_ENABLED is off.
  // ⭐ (2026-11-30, zero shifts: diag 46418248396) the gate's last answer is remembered per member on this device: The Floor's
  // row used to join the rail only when /api/community/status answered (~0.5 s), and every rail item (space-between)
  // moved ~30 px up. A member whose rail had the row has it from the first paint; the live answer still rules.
  const communityKnown = useMemo(() => readCommunityEnabled(user?.id), [user?.id])
  const { data: communityStatusLive } = useSWR(user ? '/api/community/status' : null, fetcher, {
    refreshInterval: 120_000,
  })
  const communityStatus = communityStatusLive ?? (communityKnown ? { enabled: true } : undefined)
  useEffect(() => {
    if (communityStatusLive && user?.id != null) rememberCommunityEnabled(user.id, !!communityStatusLive.enabled)
  }, [communityStatusLive, user?.id])
  const { data: communityUnread } = useSWR(
    communityStatus?.enabled && isPaid ? '/api/community/unread' : null,
    fetcher,
    { refreshInterval: 30_000 },
  )
  // Nav badge = forum-board unread + unseen @-mentions (the high-signal pull-back).
  // Pulse chat volume is deliberately NOT counted here (it would be permanent noise
  // during market hours); its aliveness shows inside /community via The Tape.
  const floorUnread = (communityUnread?.total || 0) + (communityStatus?.mentions_unseen || 0)
  // A reply from support the member has not opened yet.
  const supportUnread = useSupportUnread(Boolean(user))

  // The Help row (Release 2 spec B7a): a button that opens the Help menu beside it. The menu reports its own state,
  // so `aria-expanded` is true only while the menu THIS row opened is on screen, however it was closed.
  const helpRowRef = useRef(null)
  const [helpOpen, setHelpOpen] = useState(false)
  useEffect(() => {
    const onMenu = (e) => {
      const d = e.detail || {}
      if (d.returnTo && d.returnTo === helpRowRef.current) setHelpOpen(Boolean(d.open))
    }
    window.addEventListener(HELP_MENU_EVENT, onMenu)
    return () => window.removeEventListener(HELP_MENU_EVENT, onMenu)
  }, [])
  const { pathname } = useLocation()
  const onHelpPage = pathname === HELP_PAGE || pathname.startsWith(`${HELP_PAGE}/`)
  const helpName = supportUnread > 0
    ? `Help, ${supportUnread} new ${supportUnread === 1 ? 'reply' : 'replies'}`
    : 'Help'

  // One item's row — pulled out of the group loop below so grouping doesn't
  // duplicate the locked/badge logic per group.
  function renderItem(item) {
    // Dark launch: hide The Floor entirely until COMMUNITY_ENABLED is on.
    if (item.to === '/community' && !communityStatus?.enabled) return null
    // Show paid tools instead of hiding them — a free user can't want what
    // they can't see. Locked rows are dimmed with a gold lock and route to
    // the upgrade page rather than the tool.
    if (!shown(item)) return null
    if (isLocked(item)) {
      return (
        <Link
          key={item.to}
          className={`${styles.item} ${styles.locked}`}
          {...lockProps(item.label)}
        >
          <span className={styles.icon} aria-hidden="true"><UIcon name={item.icon} gold={false} /></span>
          <span className={styles.label}>{item.label}</span>
          <span className={styles.lock} aria-hidden="true"><UIcon name="lock" size={11} gold={false} /></span>
        </Link>
      )
    }
    return (
      <NavLink
        key={item.to}
        to={item.to === TERMINAL_PATH ? terminalNavPath
          : item.search ? { pathname: item.to, search: item.search } : item.to}
        className={({ isActive }) =>
          [styles.item, (isActive || alsoActive(item)) ? styles.active : ''].filter(Boolean).join(' ')
        }
        aria-label={item.label}
      >
        <span className={styles.icon} aria-hidden="true"><UIcon name={item.icon} gold={false} /></span>
        <span className={styles.label}>{item.label}</span>
        {item.to === '/journal' && compassUnread > 0 && (
          <span className={styles.compassBadge}
                title={`${compassUnread} Compass insight${compassUnread === 1 ? '' : 's'} waiting`}>
            {compassUnread > 9 ? '9+' : compassUnread}
          </span>
        )}
        {item.to === '/community' && floorUnread > 0 && (
          <span className={styles.compassBadge} title={`${floorUnread} unread`}>
            {floorUnread > 9 ? '9+' : floorUnread}
          </span>
        )}
      </NavLink>
    )
  }


  const railTurn = useRailOpenTurn()

  return (
    <nav data-testid="nav-sidebar" className={helpOpen ? `${styles.nav} ${styles.navHeld}` : styles.nav}
      onPointerEnter={railTurn.onPointerEnter} onPointerLeave={railTurn.onPointerLeave}>
      <Link
        to="/landing"
        className={styles.brand}
        title="UCT Intelligence — home"
        aria-label="UCT Intelligence — go to landing page"
      >
        {/* (2026-12-13, owner's pick: direction A, machined satin) the 3D compass, live (brand/Mark3D). It faces
            you at rest and turns once each time the rail opens, never on a timer (brand/useRailOpenTurn). Its box is fixed inline (46 x 46), so the nav
            never moves while it mounts. The intro flies its own Mark3D onto this exact spot, so this one hides while it
            does (html[data-intro-mark]). */}
        <Mark3D className={styles.brandLogo} size={46} tilt={6} turnKey={railTurn.turnKey} data-brand-logo="" />
        <span className={styles.brandName}>
          <span className={styles.brandNameTop}>UCT</span>
          <span className={styles.brandNameSub}>INTELLIGENCE</span>
        </span>
      </Link>

      <div className={styles.searchRow}>
        <button
          type="button"
          className={`${styles.item} ${styles.searchTrigger}`}
          onClick={() => onOpenPalette?.()}
          aria-label="Search — Ctrl+K"
        >
          <span className={styles.icon} aria-hidden="true"><UIcon name="search" gold={false} /></span>
          <span className={styles.label}>Search</span>
          <kbd className={styles.shortcutHint} aria-hidden="true">⌘K</kbd>
        </button>
      </div>

      <div className={styles.mainItems}>
        {GROUPED_NAV_ITEMS.filter((group) => group.items.some((i) => i.to !== '/support' && shown(i))).map((group) => (
          <div key={group.key} className={styles.navGroup}>
            {group.label && <div className={styles.groupLabel}>{group.label}</div>}
            {/* Support has no row of its own: the Help row in the footer opens the Help menu, whose rows lead to
                it. NAV_ITEMS keeps the '/support' entry (page titles and the nav manifest read it). */}
            {group.items.filter((i) => i.to !== '/support').map(renderItem)}
          </div>
        ))}
      </div>
      <div className={styles.bottomItems}>
        {/* Account card — identity header for the footer (avatar + name + plan).
            Fills the rail's lower space and gives one-tap account access. Avatar
            is served per-user with an initials fallback (mirrors MoreSheet). */}
        <Link
          to="/settings"
          className={styles.accountCard}
          title={planLabel ? `${accountName} — ${planLabel}` : accountName}
          aria-label={planLabel ? `Account: ${accountName}, ${planLabel}` : `Account: ${accountName}`}
        >
          <span className={styles.accountAvatar}>
            {user?.id && (
              <img
                src={`/api/auth/avatar/${user.id}`}
                alt=""
                className={styles.accountAvatarImg}
                onError={(e) => { e.target.style.display = 'none'; e.target.nextSibling.style.display = 'flex' }}
              />
            )}
            <span
              className={styles.accountInitials}
              style={user?.id ? { display: 'none' } : undefined}
            >
              {accountInitial}
            </span>
          </span>
          <span className={styles.accountText}>
            <span className={styles.accountName}>{accountName}</span>
            {planLabel && <span className={styles.accountPlan}>{planLabel}</span>}
          </span>
        </Link>
        {/* Alerts bell temporarily removed from the sidebar (owner request). To
            restore: re-add <div className={styles.alertSlot}><AlertBell /></div>
            here and the AlertBell import + .alertSlot style. */}
        {isAdmin && (
          <NavLink
            to="/admin"
            className={({ isActive }) =>
              [styles.item, isActive ? styles.active : ''].filter(Boolean).join(' ')
            }
            title="Admin"
            aria-label="Admin"
          >
            <span className={styles.icon} aria-hidden="true"><UIcon name="shield" gold={false} /></span>
            <span className={styles.label}>Admin</span>
          </NavLink>
        )}
        {showAll ? (
          <NavLink
            to="/settings"
            className={({ isActive }) =>
              [styles.item, isActive ? styles.active : ''].filter(Boolean).join(' ')
            }
            title="Settings"
            aria-label="Settings"
          >
            <span className={styles.icon} aria-hidden="true"><UIcon name="gear" gold={false} /></span>
            <span className={styles.label}>Settings</span>
          </NavLink>
        ) : sells ? (
          <Link
            className={`${styles.item} ${styles.locked}`}
            title="Settings — unlock with Pro"
            {...lockProps('Settings')}
          >
            <span className={styles.icon} aria-hidden="true"><UIcon name="gear" gold={false} /></span>
            <span className={styles.label}>Settings</span>
            <span className={styles.lock} aria-hidden="true"><UIcon name="lock" size={11} gold={false} /></span>
          </Link>
        ) : null}
        {renderItem(ALERTS_RAIL_ITEM)}
        {/* Help: a button, never a link and never locked (a member without a plan reports a problem from here too).
            It opens the Help menu beside it (components/help/HelpHost.jsx renders it; pressed again, it closes). */}
        <button
          type="button"
          ref={helpRowRef}
          className={[styles.item, styles.helpRow, (helpOpen || onHelpPage) ? styles.active : ''].filter(Boolean).join(' ')}
          data-help-row=""
          aria-haspopup="menu"
          aria-expanded={helpOpen}
          aria-label={helpName}
          onClick={(e) => openFeedback('menu', e.currentTarget, { toggle: true })}
        >
          <span className={styles.icon} aria-hidden="true"><UIcon name="help" gold={false} /></span>
          <span className={styles.label}>Help</span>
          {supportUnread > 0 && (
            <span className={styles.compassBadge} data-support-unread="" aria-hidden="true"
                  title={`${supportUnread} new ${supportUnread === 1 ? 'reply' : 'replies'} from support`}>
              {supportUnread > 9 ? '9+' : supportUnread}
            </span>
          )}
        </button>
        {/* Whop (the live trading group, a separate product) is never linked inside the phone app */}
        <PurchaseSurface>
          <a
            href={WEBSITE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className={styles.item}
            title="UCT Website"
            aria-label="UCT Website"
          >
            <span className={styles.icon} aria-hidden="true"><UIcon name="globe" gold={false} /></span>
            <span className={styles.label}>Website</span>
          </a>
        </PurchaseSurface>
      </div>
    </nav>
  )
}
