// app/src/components/MobileNav.jsx — Mobile top bar (back + title + search + movers + alerts)
//
// The full navigation directory lives in the unified MoreSheet, opened by the bottom tab bar's "More" tab
// (components/mobile/AppTabBar.jsx). ⭐ 2026-12-19 (owner decision, iOS app plan v2 §14): the top-left hamburger is
// GONE, so the tab bar and the menu are one menu, never two doors to the same list. Its place is the Back chevron,
// shown on detail routes only (lib/backTarget.js): back through the member's own history when the previous screen is
// in the app, else to the detail's parent.
import { useState, useEffect, Suspense } from 'react'
import { lazyDoor, DoorBoundary, DoorBody } from './lazyDoor'
import { SkeletonTable } from './Skeleton'
import { useLocation, useNavigate } from 'react-router-dom'
import { backTargetFor, canGoBackInApp } from '../lib/backTarget'
import AlertBell from './AlertBell'
import UIcon from './ui/UIcon'
import useKeyboardVisible from '../hooks/useKeyboardVisible'
import Sheet from './mobile/Sheet'
// ⭐ (2026-11-29, first-open bytes) the movers sheet opens on a tap: lazy, so the movers list and the ticker popup it
// opens (and through it the whole ticker search) are not in the eager entry chunk. MobileNav -> MoversSidebar was their
// static path into it; notebook first-open bytes went over budget when #3159 grew the search.
// Its failed load never reloads the page (an offline member keeps it): the sheet says so and retries on a press.
const moversDoor = lazyDoor(() => import('./MoversSidebar'))
function MoversRetry({ retry }) {
  return (
    <div role="status" style={{ padding: 16, textAlign: 'center' }}>
      Movers did not load. <button type="button" onClick={retry}>Try again</button>
    </div>
  )
}
import styles from './MobileNav.module.css'

// Flat route → title map (longest-prefix wins for nested routes).
const ROUTE_TITLES = {
  '/dashboard': 'Dashboard',
  '/morning-wire': 'Morning Wire',
  '/uct-20': 'UCT 20',
  '/breadth': 'Breadth',
  '/charts': 'Charts',
  '/calendar': 'UCT Terminal',
  '/terminal': 'UCT Terminal',
  '/screener': 'Screener',
  '/options-flow': 'Options Flow',
  '/dark-pool': 'Dark Pool',
  '/post-market': 'Post Market',
  '/model-book': 'Model Book',
  '/setup-library': 'Setup Library',
  '/desk': 'The Desk',
  '/journal': 'Journal',
  // Notebook simplify pass 2 (A7): the Notebook is named on its own (longest prefix wins over /journal).
  '/journal/notebook': 'Notebook',
  '/community': 'Community',
  '/support': 'Support',
  '/settings': 'Settings',
  '/admin': 'Admin',
  '/research': 'Research',
  // 2026-12-19 (mobile UX audit, "the top bar says UCT"): every member route names itself.
  '/today': 'Today',
  '/ai-search': 'AI Search',
  '/traders': 'Traders',
  '/live-massive': 'Live Flow',
  '/live-flow': 'Live Flow',
  '/open-flow': 'Open Flow',
  '/flow-scoreboard': 'Flow Record',
  '/catalysts': 'Catalysts',
  '/formulas/reference': 'Formula reference',
  '/formulas/library': 'Formula library',
  // QA pass 3 (2026-12-21): the top bar read "UCT" on these two
  '/alerts': 'Price alerts',
  '/account/delete': 'Delete account',
  '/portfolio-heat': 'Portfolio Risk',
  '/methodology': 'Methodology',
  '/journal-2-0': 'Journal',
}

/** The top bar's title for an address: the longest matching row, whole segments only. Exported for its test. */
export function titleFor(pathname) {
  const match = Object.keys(ROUTE_TITLES)
    .filter((p) => pathname === p || pathname.startsWith(`${p}/`))
    .sort((a, b) => b.length - a.length)[0]
  return match ? ROUTE_TITLES[match] : 'UCT'
}

export default function MobileNav({ onOpenPalette }) {
  const [moversOpen, setMoversOpen] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const keyboardOpen = useKeyboardVisible()
  // The ONE keyboard read on touch, published as html[data-keyboard-open] so the bottom tab bar (and any later
  // bottom-anchored chrome) hides by CSS instead of becoming a second consumer of the hook (hub/iframeFocusBlindSpot).
  useEffect(() => {
    const root = document.documentElement
    if (keyboardOpen) root.setAttribute('data-keyboard-open', '')
    else root.removeAttribute('data-keyboard-open')
    return () => root.removeAttribute('data-keyboard-open')
  }, [keyboardOpen])

  const pageTitle = titleFor(location.pathname)
  const back = backTargetFor(location.pathname)
  const goBack = () => {
    if (canGoBackInApp()) navigate(-1)
    else navigate(back.to, { replace: true })
  }

  return (
    <>
      {/* ── Fixed top header bar ── */}
      <header
        className={styles.topBar}
        style={{ transform: keyboardOpen ? 'translateY(-100%)' : 'none', transition: 'transform 0.2s ease' }}
      >
        {back && (
          <button type="button" className={styles.backBtn} onClick={goBack} aria-label={`Back to ${back.label}`}>
            <UIcon name="chevronLeft" size={22} gold={false} />
          </button>
        )}
        <span className={styles.pageTitle}>{pageTitle}</span>
        <div className={styles.topBarRight}>
          <button
            className={styles.moversBtn}
            onClick={() => onOpenPalette?.()}
            aria-label="Search"
          >
            <UIcon name="search" size={20} />
          </button>
          <button
            className={styles.moversBtn}
            onClick={() => setMoversOpen(true)}
            aria-label="Market movers"
          >
            <UIcon name="equity" size={20} />
          </button>
          <AlertBell />
        </div>
      </header>

      {/* ── Movers bottom-sheet (the desktop right-rail's mobile home) ── */}
      {moversOpen && (
        <Sheet open onClose={() => setMoversOpen(false)} variant="bottom-sheet" title="Movers">
          <DoorBoundary door={moversDoor} fallback={(retry) => <MoversRetry retry={retry} />}>
            <Suspense fallback={<SkeletonTable rows={8} />}><DoorBody door={moversDoor} /></Suspense>
          </DoorBoundary>
        </Sheet>
      )}
    </>
  )
}
