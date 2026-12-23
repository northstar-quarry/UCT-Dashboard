// app/src/components/mobile/AppTabBar.jsx — the phone + tablet bottom tab bar (iOS app program, 2026-12-19).
//
// ⭐ OWNER DECISION 2026-12-19 (iOS app plan v2 §14, reversing the 2026-09-01 removal on purpose): a bottom tab bar
// returns on phone and tablet, in the app AND on mobile web: Charts · Journal · Community · Options Flow · More.
// The two reasons the old `MobileTabBar` was removed are answered by construction, not by promise:
//   1. Duplication: the 5th tab IS the menu. "More" opens the one `MoreSheet`, and the top bar's hamburger is gone
//      (MobileNav), so there is still exactly one directory and one door to it.
//   2. Chart height: the bar never shows on the full-screen phone chart (`html[data-mobile-chart-shell]`, CSS below),
//      and its height token `--m-tabbar-h` (styles/mobileTokens.css) is 0 there, so the chart keeps the viewport.
// The bar is hidden while the keyboard is up (a composer owns the bottom edge; MobileNav stamps html[data-keyboard-open]) and at >= 1025 px (the desktop rail).
// No haptic on a tab switch (design language §2.7: never on tab switches). Layout is CSS only: `useMediaQuery` is stale at first paint (CLAUDE.md "Mobile layout gotcha").
import { useLocation, useNavigate } from 'react-router-dom'
import useMobileSWR from '../../hooks/useMobileSWR'
import { useContext, useEffect, useRef } from 'react'
import { AuthContext } from '../../context/AuthContext'
import { FREE_PAGES } from '../../constants/freePages'
import UIcon from '../ui/UIcon'
import styles from './AppTabBar.module.css'
import { canSellOnWeb } from '../../lib/billingMode'
import { registerShortcuts } from '../../pages/command/shortcutRegistry'
import { onNativeKeyCommand, setNativeKeyCommands } from '../../lib/nativeBridge'
import { MQ } from '../../styles/breakpoints'
import { motion } from './motionLoader'
import { idleWarmRoutes } from '../../routePrefetch'

const fetcher = (url) => fetch(url, { credentials: 'include' }).then((r) => (r.ok ? r.json() : null))

/** The four route tabs, in the owner's order. `match` lists every address the tab owns (legacy routes that redirect
 *  into it included), so the right tab lights wherever the member is. */
export const APP_TABS = Object.freeze([
  { key: 'charts', to: '/charts', label: 'Charts', icon: 'chart',
    match: ['/charts', '/watchlists', '/theme-tracker', '/multi-chart', '/research'] },
  { key: 'journal', to: '/journal', label: 'Journal', icon: 'journal', match: ['/journal', '/journal-2-0'] },
  { key: 'community', to: '/community', label: 'Community', icon: 'community', match: ['/community'] },
  { key: 'flow', to: '/options-flow', label: 'Options Flow', icon: 'flow', match: ['/options-flow'] },
])

/** The tabs warmed while the phone is idle after the first paint (lane SP): the next pages a member opens from Today.
 *  Not Charts: its chunk carries the chart engine (~2.8 MB compressed), which the charts work owns; a press on the
 *  Charts tab still warms it. Exported for its test. */
export const IDLE_WARM_TABS = Object.freeze(['journal', 'flow', 'community'])

const owns = (pathname, prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)

/** The tab key that owns an address, or 'more' for everything the menu reaches. Exported for its test. */
export function activeTabFor(pathname) {
  const tab = APP_TABS.find((t) => t.match.some((p) => owns(pathname, p)))
  return tab ? tab.key : 'more'
}

/** A modal layer is up (a sheet, the palette): a tab key or / waits for it to close. */
const modalUp = () => !!document.querySelector('[aria-modal="true"]')
const touchTier = () => { try { return window.matchMedia(MQ.touchDown).matches } catch { return false } }

/** The hardware-keyboard menu (lane R2): Search, then Cmd+1.. for each visible tab, More last. The ids are what the
 *  iPad app hands back (bridge v10 `key-commands`); the page answers the same keys itself (shortcut registry). */
export function keyMenuFor(tabs) {
  const list = [{ id: 'search', title: 'Search', input: 'k', modifiers: ['command'] }]
  ;[...tabs.map((t) => t.label), 'More'].slice(0, 5).forEach((title, i) => {
    list.push({ id: `tab.${i + 1}`, title, input: String(i + 1), modifiers: ['command'] })
  })
  return list
}

export default function AppTabBar({ onMore, moreOpen = false, onSearch }) {
  const { pathname } = useLocation()
  const navigate = useNavigate()
  // Read softly (like AlertBell): a shell rendered without an AuthProvider (tests, the public pages) shows no bar.
  const { user, isPaid } = useContext(AuthContext) || {}
  // Community is dark until COMMUNITY_ENABLED (the same gate MoreSheet and NavBar read): its tab appears with it.
  // useMobileSWR, not bare useSWR (pollingSites.rail): this bar exists only on a phone/tablet and in the iOS app, so the
  // touch halving (120 s -> 240 s) is the whole point, and the wrapper stops the tick outright while the app is hidden
  // (a backgrounded WKWebView). The answer is a dark-launch gate that flips once, not a live number.
  const { data: communityStatus } = useMobileSWR(user ? '/api/community/status' : null, fetcher, { refreshInterval: 120_000 })
  const tabs = APP_TABS.filter((t) => t.key !== 'community' || communityStatus?.enabled)

  const go = (tab) => {
    if (owns(pathname, tab.to) && pathname === tab.to) {
      // iOS convention: pressing the tab you are on returns its screen to the top.
      document.getElementById('main-content')?.scrollTo?.({ top: 0, behavior: 'smooth' })
      return
    }
    const locked = !isPaid && !FREE_PAGES.includes(tab.to)
    // Inside the phone app nothing sells (lib/billingMode.js): a locked tab opens its page, whose own guard decides.
    const to = locked && canSellOnWeb() ? '/subscribe' : tab.to
    // Lane M (top-tier audit round 2): the page crossfades in, 150 ms (motion.js; skipped under Reduce Motion, without
    // View Transitions, and until the motion chunk has loaded).
    if (!motion()?.crossFade(() => navigate(to))) navigate(to)
  }

  // ⌨️ Hardware keyboards (lane R2: iPad, also an iPhone or Android with one): Cmd/Ctrl+1..5 = the Nth tab (More last),
  // / = search where the page did not use the key, and, in the iPad app, the same list in the hold-Command overlay
  // (bridge v10). One handler for the key and for the app's menu, read through a ref so nothing re-registers.
  const keyRef = useRef(null)
  keyRef.current = { pick: (i) => { const t = tabs[i]; if (t) go(t); else if (i === tabs.length) onMore?.() }, onSearch }
  const signedIn = !!user
  useEffect(() => {
    if (!signedIn) return undefined
    motion() // fetch the motion chunk after the bar's first paint, so the first tab switch already fades
    const offKeys = registerShortcuts({
      'app.tab': (e) => {
        if (!touchTier() || modalUp()) return
        e.preventDefault()
        keyRef.current.pick(Number(e.key) - 1)
      },
      // After every other listener has had the key: a page that uses / (the screener, Settings) prevents it.
      'app.search': (e) => { setTimeout(() => { if (!e.defaultPrevented && !modalUp()) keyRef.current.onSearch?.() }, 0) },
    })
    const offNative = onNativeKeyCommand(({ id } = {}) => {
      if (id === 'search') keyRef.current.onSearch?.()
      else if (/^tab\.[1-5]$/.test(id) && !modalUp()) keyRef.current.pick(Number(id.slice(4)) - 1)
    })
    return () => { offKeys(); offNative() }
  }, [signedIn])
  // ⚡ The first tap on a tab finds its page already loaded: once signed in on the touch tier (the bar is CSS-hidden
  // on a desktop, so a desktop warms nothing), the likely next tabs are fetched one by one while the phone is idle.
  // Once per mount; routePrefetch.js skips Save-Data and 2g and waits while the app is hidden.
  const idleKey = signedIn ? tabs.filter((t) => IDLE_WARM_TABS.includes(t.key) && !owns(pathname, t.to)).map((t) => t.to).join('|') : ''
  const idleStop = useRef(null)
  useEffect(() => {
    if (!idleKey || idleStop.current || !touchTier()) return
    idleStop.current = idleWarmRoutes(idleKey.split('|'))
  }, [idleKey])
  useEffect(() => () => { idleStop.current?.() }, [])
  const menuKey = signedIn ? tabs.map((t) => t.label).join('|') : ''
  useEffect(() => {
    setNativeKeyCommands(menuKey ? keyMenuFor(menuKey.split('|').map((label) => ({ label }))) : [])
  }, [menuKey])

  if (!user) return null

  const active = moreOpen ? 'more' : activeTabFor(pathname)

  return (
    <nav className={styles.bar} aria-label="Main" data-app-tabbar="">
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          className={styles.tab}
          aria-current={active === t.key ? 'page' : undefined}
          data-tab={t.key}
          data-prefetch-route={t.to}
          onClick={() => go(t)}
        >
          <span className={styles.icon} aria-hidden="true"><UIcon name={t.icon} size={22} gold={false} /></span>
          <span className={styles.label}>{t.label}</span>
        </button>
      ))}
      <button
        type="button"
        className={styles.tab}
        aria-current={active === 'more' ? 'page' : undefined}
        aria-haspopup="dialog"
        aria-expanded={moreOpen}
        data-tab="more"
        onClick={() => onMore?.()}
      >
        <span className={styles.icon} aria-hidden="true"><UIcon name="menu" size={22} gold={false} /></span>
        <span className={styles.label}>More</span>
      </button>
    </nav>
  )
}
