// app/src/components/mobile/moreNav.js — the More menu's rows, in the SHELL (UX audit 2026-12-27, finding 4).
// The full menu (MoreSheet.jsx) is a lazy door; the instant menu (MoreSheetInstant.jsx) draws when More is tapped
// before that door has loaded (the first seconds after a cold start, Save-Data, or a chunk a deploy deleted). Both
// read the rows and the one filter here, so they can never list different pages.
import { FREE_PAGES } from '../../constants/freePages'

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
      { to: '/alerts', label: 'Alerts', icon: 'bell' },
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

/** The rows a section shows. On the web every tool is listed (a locked one routes to the upgrade page); in the phone
 *  apps (`sells` false) a locked tool is left out. Community waits for its own status (dark launch). */
export function menuItems(section, { sells, showAll, communityEnabled }) {
  return section.items
    .filter((l) => l.to !== '/community' || communityEnabled)
    .filter((l) => sells || showAll || FREE_PAGES.includes(l.to))
}

/** A row a member without a plan cannot open (it routes to /subscribe). */
export const isLockedItem = (item, showAll) => !showAll && !FREE_PAGES.includes(item.to)
