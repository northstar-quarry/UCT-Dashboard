import { Fragment, Suspense, useEffect, useLayoutEffect, useRef, useState, lazy } from 'react'
import { Outlet, useLocation, useNavigationType } from 'react-router-dom'
import NavBar from './NavBar'
import MobileNav from './MobileNav'
import CommandPaletteGate from './CommandPaletteGate'
import CaptureHost from '../pages/journal-2-0/components/notebook/CaptureHost'
// Wave 14 (lane W14-C1): the ONE mount of the registered-tour gate. Tours start on Journal pages
// (a trade, My Playbook, the setups board) as well as the Notebook, and a tour must survive the
// navigation to its own start, so it lives here rather than in any one page. Eager and small:
// the engine and every tour's steps stay lazy chunks fetched only when a tour is wanted.
import RegistryToursGate from '../pages/journal-2-0/components/notebook/onboarding/RegistryToursGate'
import { OTHER_TOURS } from '../pages/journal-2-0/components/notebook/onboarding/tourRegistry'
import FeedbackWidget from './FeedbackWidget'
import { registerFirstRunSlot } from './firstRun/firstRunStage'
import ChartsDeskHost from '../pages/charts/ChartsDeskHost'
import RouteErrorBoundary from './RouteErrorBoundary'
import { usePageKey } from '../lib/routePageKey'
import HubRoot from '../hub/HubRoot'
import NotebookHubSection from '../hub/sections/NotebookHubSection'
import HomeHubSection from '../hub/sections/HomeHubSection'
import useHubActive from '../hub/useHubActive'
import { HubProvider } from '../hub/HubContext'
// Lane BY (2026-12-23): the More sheet is a lazy door, off the Notebook's first open (its byte budget gates promotion).
// It renders nothing while closed (every fetch inside waits for `open`), so nothing on screen changes: on touch it is
// warmed once the browser is idle after first paint, and again on the More tab's press, so the first tap finds it loaded
// and lazyDoor resolves it in the same frame (no fallback). Rail: components/Layout.moreSheetLazy.test.jsx.
import { lazyDoor, DoorBoundary, DoorBody } from './lazyDoor'
const moreDoor = lazyDoor(() => import('./mobile/MoreSheet'))
const warmMore = () => { moreDoor.preload().catch(() => {}) }
import AppTabBar from './mobile/AppTabBar'
import { useIsTouch } from '../hooks/useBreakpoint'
import { useScreenerWorkspaceFlag } from '../pages/screener/workspace/workspaceFlag'
import { MoreSheetContext } from './mobile/MoreSheetContext'
import { TickerHubProvider } from './mobile/TickerHubContext'
import TickerHubSheet from './mobile/TickerHubSheet'
import usePreferences from '../hooks/usePreferences'
// (2026-12-02) a keyed reader (hooks/usePreferences `keys`): this renders again only when one of these changes, not on
// every save of any preference (the board saves its layout and linked tickers while the member works)
// `theme_choice` is not stored: usePreferences derives it from `theme` for a member on System (lib/theme/systemTheme.js).
const PREF_KEYS = ['theme', 'theme_choice']
import { ethSwitchOn } from '../data/deviceStore/ethSwitch'
import { APP_THEME_BY_ID, isUctTheme, uctThemeId, applyAppTheme, clearAppThemeVars, writeThemeCache } from '../styles/appThemes'
import { titleForPath } from '../surfaces/pageTitle.js'
import { SkipLinkSlotContext, MAIN_CONTENT_ID } from './skipLinks'
import styles from './Layout.module.css'
import { syncStatusBar, syncThemeColor } from '../lib/statusBar'
import { hasNativeCapability, isMobileApp } from '../lib/nativeBridge'
import AppOnboardingGate from './mobile/AppOnboardingGate'
import { rememberScroll, flushScrollMemo, savedScroll, restoreScroll } from '../lib/scrollMemo'
import { wireStatusBarTap } from '../lib/statusBarTap'
// X7 `?hub=SYM` on any page + Lane Y4's place recorder ("Pick up where you left off"): ONE lazy chunk, so first paint
// carries neither (ContinuityHost.jsx)
const ContinuityHost = lazy(() => import('./ContinuityHost'))

// Off first load, so it costs the Notebook's byte budget nothing. Plain lazy with a null fallback:
// the toast must never reload the page or reach an error screen.
const AccountHours = lazy(() => import('./AccountHours').catch(() => ({ default: () => null })))
const UpdateReadyToast = lazy(() => import('./UpdateReadyToast').catch(() => ({ default: () => null })))
// The phone app's home-screen quick actions and in-place links (lib/quickActions.js). Off first load like the two above:
// it costs the Notebook's byte budget nothing, and it mounts only in a shell with the `quick-actions` capability.
// The scheduled-deletion notice renders nothing for nearly every member, so it is off first load too (it made room in
// the Notebook's byte budget for the quick actions above: first open read 1,233 B under master on a local build).
const DeletionBanner = lazy(() => import('./DeletionBanner').catch(() => ({ default: () => null })))
// The page's one general toast (lib/appToast.js): lib/ code with no screen of its own says a sentence through it.
const AppToast = lazy(() => import('./AppToast').catch(() => ({ default: () => null })))
const NativeRouteListener = lazy(() => import('./NativeRouteListener').catch(() => ({ default: () => null })))
// The phone app's lock-screen watch (uct-ios lane L): keeps a running watch fed while the app is open. Fetched only
// in a shell with the `live-activity` capability; off first load.
const LockScreenWatchHost = lazy(() => import('./mobile/LockScreenWatchHost').catch(() => ({ default: () => null })))
// The phone app's store-rating bookkeeping (uct-ios lane A1, lib/reviewPrompt.js): only in a shell with `store-review`.
const ReviewPromptHost = lazy(() => import('./mobile/ReviewPromptHost').catch(() => ({ default: () => null })))
// The phone app's offline pages (uct-ios bridge v11, lib/offlineSnapshot.js): only in a shell with `offline-snapshot`.
const OfflineSnapshotWriter = lazy(() => import('./mobile/OfflineSnapshotWriter').catch(() => ({ default: () => null })))
// Offline / reconnecting on phones and tablets (top-tier audit #5): drawn rarely, so off first load.
const ConnectionBanner = lazy(() => import('./mobile/ConnectionBanner').catch(() => ({ default: () => null })))

function usePageTracking() {
  const location = useLocation()
  const lastPath = useRef(null)

  useEffect(() => {
    const path = location.pathname
    if (path === lastPath.current) return
    lastPath.current = path

    // ⛔ DO NOT reinstate a `document.cookie` check here. `uct_session` is
    // set httponly=True (api/routers/auth.py:1657), so JS can never see it
    // and this hook recorded ZERO rows for its entire life. The endpoint
    // already requires auth (Depends(get_current_user)); an anonymous call
    // 401s and costs nothing. Guard on auth state or not at all.

    // Fire-and-forget — no await, no error handling
    fetch('/api/auth/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: path }),
    }).catch(() => {})
  }, [location.pathname])
}

// S1 CP2 — the shell's ONE consumer of the CP1 surface manifest (`kind`).
// Mirrors usePageTracking's own dedup shape: one effect keyed on the pathname,
// a ref so an unrelated re-render never re-runs it. `titleForPath` returns
// `null` for anything the manifest does not classify `'surface'` (or that
// `NAV_ITEMS` names no label for) -- `null` means LEAVE `document.title` AS IT
// STANDS, never reset it to a generic default. A child/detail route under a
// surface therefore keeps that surface's title rather than losing it, and a
// route CP2 does not cover behaves exactly as it did before this shipped.
function usePageTitle() {
  const location = useLocation()
  const lastPath = useRef(null)

  useEffect(() => {
    const path = location.pathname
    if (path === lastPath.current) return
    lastPath.current = path

    const title = titleForPath(path, location.search)
    if (title) document.title = title
  }, [location.pathname])
}

export default function Layout({ children }) {
  // the routed page's key: remounted per path under the shell's route boundary (lib/routePageKey.js)
  const pageKey = usePageKey()
  // The floating Help "?" stays off /charts (owner 11-15): it sat over the workspace's top row.
  // Every other page keeps it; on a chart, "?" (the chart toolbar's key) still opens the shortcuts.
  // Breadth's top bar owns the top-right corner too, so it stays off /breadth as well.
  const { pathname, search, hash, key: locationKey } = useLocation()
  const navigationType = useNavigationType()
  const onCharts = /^\/charts(\/|$)/.test(pathname)
  const onBreadth = /^\/breadth(\/|$)/.test(pathname)
  const onScreenerBoards = useScreenerWorkspaceFlag() && /^\/screener(\/|$)/.test(pathname)
  usePageTracking()
  usePageTitle()
  const { prefs } = usePreferences(true, { keys: PREF_KEYS })

  // Pre-seed IndexedDB with the Universe Bars Pack so D/W/M charts are instant
  // on first view. Idle-deferred + idempotent + safe on any failure; only runs
  // inside the authed shell (never for anonymous landing-page visitors).
  // Loaded on demand: the downloader is not in the page's first chunk (the chart's own signals are lib/firstChartPaint.js).
  useEffect(() => { import('../lib/barsPackClient').then((m) => m.initBarsPack()).catch(() => { /* the next load has it */ }) }, [])

  // Apply the app theme to the <html> element.
  //
  // Two ALWAYS-PRESENT base themes: 'oled' (default) and 'light'. The legacy
  // 'midnight' / 'dim' / 'system' options were removed 2026-08-23 — any account
  // still holding one of those values resolves to OLED here (we never fall back
  // to bare :root, so the retired Midnight-green palette can no longer render).
  //
  // A value like 'uct:slate' selects a UCT App Theme from the catalog: we set its
  // BASE (oled/light) on data-theme so un-overridden tokens stay legible, then
  // write the theme's tokens as inline custom properties on <html>. Any other
  // value clears those inline props and uses the plain base theme.
  //
  // ⭐ System (stored 'auto', owner approved 2026-12-22): `prefs.theme` arrives here ALREADY RESOLVED to 'light' / 'oled'
  // and changes live with the device (hooks/usePreferences + lib/theme/systemTheme.js); `theme_choice` is 'auto'.
  useEffect(() => {
    const el = document.documentElement
    const t = prefs.theme
    // Cache the resolved theme so the next load paints it BEFORE React mounts (the
    // inline script in index.html) — no OLED-black flash for a Graphite/uct: user.
    writeThemeCache(prefs.theme_choice ?? t)
    if (isUctTheme(t)) {
      const theme = APP_THEME_BY_ID[uctThemeId(t)]
      if (theme) { applyAppTheme(el, theme); return }
      // Unknown uct id (e.g. a retired theme): fall back to OLED, cleanly.
    }
    clearAppThemeVars(el)
    // A member with no saved theme gets OLED: usePreferences DEFAULTS.theme is
    // 'oled' (since 6279fec750). 'dark' = the Graphite theme, whose palette IS the
    // tokens.css :root ramp (data-theme "dark" has no override block, so :root
    // shows through). 'light' is the other explicit base.
    el.dataset.theme = t === 'light' ? 'light' : t === 'oled' ? 'oled' : 'dark'
  }, [prefs.theme, prefs.theme_choice])

  // iOS app program PR-11: the status bar's text follows the theme (dark text on a light theme).
  // Runs after the theme effect above; a no-op outside a shell with `status-bar`.
  // ...and so does <meta name="theme-color"> (the browser's and Android's bars), from the applied theme's own --bg.
  useEffect(() => { syncStatusBar(document.documentElement); syncThemeColor(document.documentElement) }, [prefs.theme])

  // Smooth theme transitions
  useEffect(() => {
    document.documentElement.style.transition = 'background-color 0.3s ease, color 0.3s ease'
    return () => { document.documentElement.style.transition = '' }
  }, [])

  const [moreOpen, setMoreOpen] = useState(false)
  // (review of #3467) the shell is no longer remounted by a navigation, so what it used to reset rides the page key: the
  // mobile More sheet (a transient menu) closes on a change of page (adjusted in render)
  const [morePageKey, setMorePageKey] = useState(pageKey)
  if (morePageKey !== pageKey) { setMorePageKey(pageKey); if (moreOpen) setMoreOpen(false) }
  const openMore = () => { warmMore(); setMoreOpen(true) }
  // A chunk that failed to load (offline) is tried again on the next opening: closed and never loaded, the door is not
  // rendered at all, so each opening mounts a fresh boundary, and reset() gives it a fresh lazy.
  const toggleMore = () => { warmMore(); moreDoor.reset(); setMoreOpen((v) => !v) }

  // The visible NavBar/MobileNav search triggers (2026-09-03 discoverability
  // slice) open the SAME palette the Ctrl/Cmd+K hotkey does — CommandPalette
  // stays self-contained; this is just the imperative handle to reach it.
  const paletteRef = useRef(null)
  const openPalette = () => paletteRef.current?.open()

  // Spec §2 exception (a): whether the hub will actually be showing — the
  // ONE authority for that question lives in `hub/useHubActive.js`,
  // which already requires (max-width:1023px) and (pointer:coarse), so this
  // single read already means "hub enabled AND the viewport is touch."
  const hubActive = useHubActive()
  // Mount decisions only (never layout): whether the help menu must be mounted to answer More's "Help & feedback".
  const isTouch = useIsTouch()
  // The More sheet's idle warm (see moreDoor above): touch only, where the tab bar and the phone chart's Menu live.
  useEffect(() => {
    if (!isTouch || moreDoor.loaded()) return undefined
    const ric = typeof window !== 'undefined' && window.requestIdleCallback
    const id = ric ? ric(warmMore, { timeout: 3000 }) : setTimeout(warmMore, 1500)
    return () => (ric ? window.cancelIdleCallback?.(id) : clearTimeout(id))
  }, [isTouch])
  // Desktop keeps the "?" off Charts, Breadth and the Screener's boards (their own corners); touch mounts it everywhere (see the mount).
  const feedbackOffHere = !isTouch && (onCharts || onBreadth || onScreenerBoards)

  // F4 / A2R-01 (WCAG 2.4.1): "Skip to main content" moves focus to <main>, which takes focus
  // only programmatically (tabIndex -1). ⛔ Focused here, never by the anchor's own jump: a bare
  // `#main-content` navigation would change the router's location for every page in the app.
  const mainRef = useRef(null)
  // ⛔ (review of #3467, F1) <main> is the app's scroller and is no longer remounted by a navigation: a new PAGE opens at the
  // top, set before its paint (no jump); an in-page hash link (#anchor) keeps its own scroll
  const scrolledPageRef = useRef(pageKey)
  // iOS app program (2026-12-19, mobile plan §2.2): Back (the top bar's chevron, the edge swipe, the browser's own)
  // returns to where the member was in the list, not its top. Each history entry's scroll is remembered as it moves;
  // a POP restores it once the page has grown tall enough to hold it (a list still loading is retried for ~1 s).
  // Top-tier audit #3: the same numbers outlive the page (lib/scrollMemo.js), so a reload or a cold start after the OS
  // killed the app lands where the member was; they reach storage when the page hides or the entry changes.
  const scrollMemoRef = useRef(new Map())
  const placeRef = useRef('')
  placeRef.current = pathname + search
  useEffect(() => {
    const el = mainRef.current
    if (!el || !locationKey) return undefined
    const memo = scrollMemoRef.current
    const place = placeRef.current
    const onScroll = () => {
      memo.delete(locationKey)
      memo.set(locationKey, el.scrollTop)
      if (memo.size > 60) memo.delete(memo.keys().next().value)
      rememberScroll(locationKey, place, el.scrollTop)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => { el.removeEventListener('scroll', onScroll); flushScrollMemo() }
  }, [locationKey])
  useEffect(() => {
    const onHide = () => { if (document.visibilityState !== 'visible') flushScrollMemo() }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', flushScrollMemo)
    return () => { document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', flushScrollMemo) }
  }, [])
  // Top-tier audit #11: a tap on the iOS status bar scrolls the top-most scroller (an open sheet's body, else <main>) to
  // its top, and stops a restore still retrying (lib/statusBarTap.js). A no-op outside the iOS app (bridge v9+).
  useEffect(() => wireStatusBarTap(() => mainRef.current), [])
  // The page this document opened on (a reload, or the shell reopening the last page): its saved place, given up to
  // ~4 s for the content to arrive, and dropped the moment the member touches or scrolls.
  useLayoutEffect(() => {
    const el = mainRef.current
    if (!el || hash) return undefined
    const saved = savedScroll(locationKey, pathname + search)
    if (!(saved > 0)) return undefined
    const first = pageKey
    return restoreScroll(el, saved, { frames: 240, alive: () => scrolledPageRef.current === first })
  }, [])   // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (scrolledPageRef.current === pageKey) return
    scrolledPageRef.current = pageKey
    if (hash) return
    const el = mainRef.current
    if (!el) return
    const saved = navigationType === 'POP'
      ? (scrollMemoRef.current.get(locationKey) ?? savedScroll(locationKey, pathname + search, { keyOnly: true }))
      : undefined
    el.scrollTop = 0
    if (!(saved > 0)) return
    restoreScroll(el, saved, { frames: 60, alive: () => scrolledPageRef.current === pageKey })
  }, [pageKey])   // eslint-disable-line react-hooks/exhaustive-deps
  const skipToMain = (e) => {
    e.preventDefault()
    mainRef.current?.focus()
  }
  // The slot a page's own skip link renders into (components/skipLinks.jsx), so it is the
  // SECOND Tab stop, right after this one.
  const [skipSlot, setSkipSlot] = useState(null)

  return (
    <SkipLinkSlotContext.Provider value={skipSlot}>
    <TickerHubProvider>
      <MoreSheetContext.Provider value={openMore}>
        <div className={styles.shell}>
          {/* ⛔ FIRST in the shell, before the nav: the first Tab stop on every page. Hidden until
              it takes focus (Layout.module.css); a fixed, zero-size box, so it moves no layout.
              Rail: components/Layout.skipLink.test.jsx. */}
          <div className={styles.skipLinks}>
            <a href={`#${MAIN_CONTENT_ID}`} className={styles.skipLink} onClick={skipToMain}>
              Skip to main content
            </a>
            <span ref={setSkipSlot} data-skip-link-slot="" />
          </div>
          {/* Desktop sidebar — hidden at <=1024px via CSS */}
          <NavBar onOpenPalette={openPalette} />
          {/* Mobile top bar — shown at <=1024px via CSS: Back (detail routes), title, search, movers, bell.
              ⭐ 2026-12-19 (owner decision, iOS app plan v2 §14): the menu door moved to the bottom tab bar's
              "More" tab (AppTabBar, below <main>), and the hamburger left, so the ONE MoreSheet still has one
              door per screen. The phone chart shell, which hides both bars, keeps its own Menu trigger in the
              symbol strip via MoreSheetContext. */}
          <MobileNav onOpenPalette={openPalette} />
          {isTouch && <Suspense fallback={null}><ConnectionBanner /></Suspense>}
          {/* HubProvider wraps <main> (not just HubRoot): Phase 3 section
              controllers call useHubMode()/useHubCursor() from INSIDE the
              pages <main> renders, and the hub cannot own an index into a
              list it cannot see (spec §2 exception (b)). Purely a context
              provider — no DOM node of its own — so wrapping it here changes
              nothing about what renders below when the hub is off. */}
          <HubProvider>
            <main id={MAIN_CONTENT_ID} ref={mainRef} tabIndex={-1} className={styles.main}>
              {/* ⭐ The app's route-level <Suspense> in App.jsx wraps the WHOLE
                  <Routes>, so a section whose chunk is not resolved yet unmounts
                  the ENTIRE shell — this nav, the header, everything — behind the
                  full-screen "Loading page" splash. That is what members feel as
                  the app "reloading" when they switch sections, and it was never
                  specific to one page: measured on prod 2026-09-07, entering
                  /uct-20 held it 878 ms and /options-flow 1,235 ms.

                  This boundary sits NEARER the suspending route, so React uses it
                  first and the chrome stays on screen — only the content area
                  swaps, which is what every already-visited section already felt
                  like. Keep it INSIDE <main> for that reason; hoisting it above
                  the nav would restore the old behaviour.

                  Rail: components/Layout.routeSuspense.test.jsx. */}
              {/* Wave 10 follow-up F5: the first-run slot. A one-time card (the voice orb's
                  "Meet Compass", the "New in your Notebook" offer) is portaled HERE. Both cards are
                  toasts (position: fixed, VIS-4 and its Tier 2 follow-up), so their arrival moves
                  nothing on the page; the slot itself is empty and has no box at all.
                  components/firstRun/firstRunStage.js; rail Layout.firstRunSlot.test.jsx. */}
              <div ref={registerFirstRunSlot} data-first-run-slot="" />
              {/* iOS PR-7b: "Your account will be deleted on ..." + Cancel deletion, only while scheduled. */}
              <Suspense fallback={null}><DeletionBanner /></Suspense>
              <Suspense fallback={null}><AppToast /></Suspense>
              {/* "A new version is ready." position: fixed like the first-run cards, so it moves
                  nothing; all of its state lives in the leaf (components/UpdateReadyToast.jsx). */}
              <Suspense fallback={null}><UpdateReadyToast />{ethSwitchOn() && <AccountHours />}</Suspense>
              {/* The Charts workspace, kept mounted while a board is popped out so changing page does
                  not close the windows on the other monitors. Before the Suspense below on purpose:
                  a page that suspends must not take the board with it. A Layout rendering explicit
                  children has no routes, so no workspace either. The state lives in this leaf, not in
                  Layout (pages/charts/ChartsDeskHost.jsx). */}
              {children == null && (
                <ChartsDeskHost fallback={<div className={styles.routeFallback} aria-busy="true" />} />
              )}
              <Suspense fallback={<div className={styles.routeFallback} aria-busy="true" />}>
                {/* ⭐ (2026-11-30, page switches) the PAGE is remounted per path here, under this boundary, not the whole
                    shell above it (lib/routePageKey.js): this boundary stays mounted, so a switch to a page whose chunk is
                    still loading keeps the page it leaves on screen (a transition) instead of painting an empty <main>. */}
                {/* QA pass 3 follow-up (O12): the page's own error boundary, INSIDE the shell. App.jsx's boundary sits
                    above Layout, so offline (a page whose code was never fetched) its "You are offline" page took the
                    top bar and the tab bar with it. Here the bars stay; a tab tap tries the next page. */}
                <RouteErrorBoundary inShell><Fragment key={pageKey}>{children ?? <Outlet />}</Fragment></RouteErrorBoundary>
              </Suspense>
            </main>
            {/* Backdrop dim behind the desktop nav while it is hovered-open, so the
                expanded rail reads as a DRAWER over the page (content clearly behind
                it) instead of the panel edge "cutting off" the page title/content.
                Driven purely by CSS `nav:hover ~ .navScrim` (a SIBLING of the nav, both
                children of .shell: keep it so) — see Layout.module.css. */}
            <div className={styles.navScrim} aria-hidden="true" />
            {/* Spec §2 exception (a): on a touch viewport with the hub enabled,
                the hub IS the corner (§2c) — Voice and Feedback fold into it
                instead of floating separately. Only the MOUNT CONDITION
                changes here; FeedbackWidget's own internals are untouched.
                Desktop / hub-disabled: `hubActive` is false, so this renders
                exactly as before.
                ⚠️ FloatingOrb (`components/voice/FloatingOrb.jsx`) is NOT
                reachable from Layout to gate the same way — it mounts from
                `GlobalVoiceLayer` as a SIBLING of the route tree in App.jsx
                (`<GlobalVoiceGate/>`), never a descendant of `<Layout/>`.
                Gating it would mean editing App.jsx or FloatingOrb.jsx, both
                outside this file's scope — see the Wiring engineer's report. */}
            {/* 2026-12-19 (one floating control per screen, owner decision): on touch the "?" is not drawn at all
                (FeedbackWidget.module.css); its menu opens from More → "Help & feedback" (MoreSheet), so it is
                mounted on every touch page, the chart and Breadth included, to answer that door. */}
            {!hubActive && !feedbackOffHere && <FeedbackWidget />}
            {/* §3.7 — the Notebook's controller mounts HERE rather than inside its page,
                the only section that does. Rule 12 forbids editing NotebookTab.jsx, and
                R-18's `data-note-card-id` makes the note list readable from the DOM, so the
                'hub cannot own an index into a list it cannot see' reason above does not
                apply to it. Renders nothing. See hub/sections/notebookSection.js. */}
            <NotebookHubSection />
            {/* §3.8a — Home's controller, the second hub-side mount and for a different reason:
                its list is the REGISTRY's own route-backed section order (plus `lastSection`
                promoted), not anything Dashboard.jsx renders, so the "hub cannot own an index into
                a list it cannot see" rule above has nothing to bite on. Renders nothing; registers
                only while the route resolves to the home mode. See hub/sections/homeSection.js. */}
            <HomeHubSection />
            <HubRoot />
          </HubProvider>
          {/* The touch tab bar: an IN-FLOW last row of the column shell (AppTabBar.module.css), so <main> ends where it
              begins. Display none at >= 1025 px and on the full-screen phone chart. */}
          <AppTabBar onMore={toggleMore} onMoreIntent={warmMore} moreOpen={moreOpen} onSearch={openPalette} />
          {(moreOpen || moreDoor.loaded()) && (
            <DoorBoundary door={moreDoor} fallback={() => null}>
              <Suspense fallback={null}><DoorBody door={moreDoor} open={moreOpen} onClose={() => setMoreOpen(false)} /></Suspense>
            </DoorBoundary>
          )}
          <TickerHubSheet />
          {/* X7: `?hub=SYM` on any page opens the hub over it (one-shot, stripped); Y4: the member's places. */}
          <Suspense fallback={null}><ContinuityHost /></Suspense>
          <CommandPaletteGate ref={paletteRef} />
          {hasNativeCapability('quick-actions') && <Suspense fallback={null}><NativeRouteListener paletteRef={paletteRef} /></Suspense>}
          {hasNativeCapability('live-activity') && <Suspense fallback={null}><LockScreenWatchHost /></Suspense>}
          {hasNativeCapability('store-review') && <Suspense fallback={null}><ReviewPromptHost /></Suspense>}
          {hasNativeCapability('offline-snapshot') && <Suspense fallback={null}><OfflineSnapshotWriter /></Suspense>}
          {/* parity:exempt the phone apps' first-run cards (notifications, Face ID, a phone's first open); the browser and
              the desktop app start from the site's own sign-up and Getting started (lane R2) */}
          {isMobileApp() && <AppOnboardingGate />}
          {/* The ONE capture dialog, mounted once app-wide so every door -- palette,
              hotkey, note, research workspace, surfaces -- opens the same product. */}
          <CaptureHost />
          {/* Wave 14 (W14-C1): registered tours, app-wide (Help's Replay, the offer, the
              checklist and the resurfacing explainer all open through it). Renders nothing
              until a tour is wanted and its capability's flag is on. */}
          <RegistryToursGate tours={OTHER_TOURS} />
        </div>
      </MoreSheetContext.Provider>
    </TickerHubProvider>
    </SkipLinkSlotContext.Provider>
  )
}
