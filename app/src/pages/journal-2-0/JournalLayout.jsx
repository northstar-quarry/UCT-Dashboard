/**
 * Journal 2.0 — P4 nested-route shell (Task A2).
 *
 * Replaces the legacy 8-tab `?j2tab=` state machine (`JournalTwoRoot`, still
 * rendered by the kill-switch for `v8`) with a 6-item primary nav over nested
 * routes:
 *   Today `/journal` · Trades `/journal/trades` · Calendar `/journal/calendar`
 *   · Notebook `/journal/notebook` · Insights `/journal/insights`
 *   · Compass `/journal/compass` (paid-gated)
 *
 * The header pieces (AccountSelector, Generate report, Settings gear, ?
 * shortcuts) + the consolidated modals carry over from `JournalTwoRoot`
 * verbatim. The active surface renders through <Outlet/>; `settings` (loaded
 * the same way JournalTwoRoot loads it) threads to the surfaces via Outlet
 * context so Trades/Journal can pass it to the existing tab components.
 *
 * The surfaces GROUP the existing tab components (Open positions + Trade
 * Journal → Trades segments; Calendar and Notebook each → their own top-level
 * route; Analytics → Insights; Compass → Compass) — they are NOT rewritten
 * here. Deep
 * content-merge (single unified table, server pagination) is P5 ("nav moves
 * once").
 */

import { Fragment, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { NavLink, Navigate, Outlet, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useHotkeys } from 'react-hotkeys-hook'
import UIcon from '../../components/ui/UIcon'
import {
  feedbackMenuMounted, openFeedback, registerHelpHost, registerShortcutsHost,
} from '../../components/feedbackDoor'
import { SUPPORT_PATH } from '../../components/helpAnchors'
import {
  OPEN_JOURNAL_TOOLS_EVENT, isNotebookListAddress, isNotebookNoteAddress, journalToolsDoorMounted, subscribeJournalToolsDoor,
} from './lib/journalToolsDoor'
import useRovingTabIndex from '../../hooks/useRovingTabIndex'
import { useIsDesktop, useIsPhone } from '../../hooks/useBreakpoint'
import RouteFocusTarget from './lib/routeFocus'
import { useOnePage } from '../../lib/routePageKey'
import { useIsPaid } from '../../context/AuthContext'
import useJ2Settings from './hooks/useJ2Settings'
import useBrokerSync from './hooks/useBrokerSync'
import useInstantFills from './hooks/useInstantFills'
import useJournalDataVersion from './hooks/useJournalDataVersion'
import { useFeatureFlag } from './featureFlags'
import { mapJ2TabToRoute } from './j2tabRedirect'
import { isCompactHeaderRoute } from './lib/compactHeaderRoute'
import { NOTEBOOK_PATH } from './lib/journalRoutes'
import { useJournalWorkspace } from './board/workspaceFlag'
import { loadWorkspace } from './board/loadWorkspace'
import J2PriceProvider from './J2PriceProvider'
import { TileCardSkin } from '../../components/TileCard'
import { SheetSkin } from '../../components/mobile/sheetSkin'
import { JOURNAL_WINDOW } from './components/windowLook'
import { runJ2LocalStorageMigrations } from './lib/localStorageMigrate'
import lazyChunk from './lib/lazyChunk'
// ⭐ I-A bytes: the cheat sheet loads on its first open (`?` or the header button), through its
// chunk door, never with the page. ⛔ Never a static import of ShortcutCheatSheet
// (rail: components/notebook/RefusedCopyOffer.lazy.test.js).
import ShortcutCheatSheet from './components/ShortcutCheatSheetDoor'
import { pageSection } from './lib/shortcutPage'
import LogTradeButton from './LogTradeButton'
import JournalMobileNav from './JournalMobileNav'
import TrialBanner from './components/TrialBanner'
import LoadFailed from './components/LoadFailed'
import Guard, { WindowGuard } from './components/Guard'
import styles from './JournalLayout.module.css'
import { AgentDockButton } from '../../agent/AgentProvider'
import { useJournalAgentHost } from '../../agent/hosts/usePageAgentHosts'
import { canSellOnWeb } from '../../lib/billingMode'

// Wave 14 perf lane (docs/notebook/wave14-perf.md): the header's three on-demand dialogs load
// when first opened, not with the shell. Each is mounted only while its flag below is true, so
// nothing about when or how it shows changes -- only that its code is fetched on that first
// open instead of before the Journal (and so the Notebook) can render. ~34 kB of minified JS
// off `bytes.notebook_first_open`, most of it PortfolioSettingsModal.
const PortfolioSettingsModal = lazyChunk(() => import('./components/PortfolioSettingsModal'))
const NewAccountModal = lazyChunk(() => import('./components/accounts/NewAccountModal'))
// The Journal as one section of boards (board/JournalWorkspace.jsx), while its flag is on.
const JournalWorkspace = lazyChunk(loadWorkspace)
// The old header's account picker (the boards' bar has its own): it brings a popover, the delete dialog and the balances,
// which the Notebook's first open need not wait for. It keeps its place while it comes.
const AccountSelector = lazyChunk(() => import('./components/accounts/AccountSelector'))
const GenerateReportModal = lazyChunk(() => import('./components/GenerateReportModal'))

// The 6 primary surfaces. Compass is `paidOnly` — shown always (never hidden;
// Free tier sees a designed teaser, per spec §61), disabled + lock glyph when
// the user isn't paid. Community + Accounts are reachable routes but NOT
// primary nav items (they live in the header/overflow — A5 refines them).
// Exported so JournalLayout.rovingNav.test.jsx can walk it without retyping
// the list a second time (mirrors NavBar.jsx's NAV_ITEMS export).
export const PRIMARY_NAV = [
  { to: '/journal', label: 'Today', icon: 'sun', end: true },
  { to: '/journal/trades', label: 'Trades', icon: 'equity' },
  { to: '/journal/calendar', label: 'Calendar', icon: 'calendar' },
  { to: NOTEBOOK_PATH, label: 'Notebook', icon: 'journal' },
  { to: '/journal/insights', label: 'Insights', icon: 'chart' },
  { to: '/journal/compass', label: 'Compass', icon: 'compass', paidOnly: true },
]

// Legacy `g>` navigation chords (Task A4). The old 8-tab shell (JournalTwoRoot)
// bound these to setNestedTab(); under the v5 shell they alias to the new nested
// routes so muscle memory survives the 8→5 nav swap (spec §65). Each chord maps
// to the surface that replaced its old tab, preserving the segment where the tab
// became a segmented surface (`positions`→Trades/Open, `journal`→Trades/Closed,
// `calendar`/`notebook`→Journal segments). `g>o` ("o" for the Today overview) is
// a NEW primary alias for the Today landing that the old shell never had.
// Exported as a pure map so the chord→route wiring is unit-testable in isolation.
export const HOTKEY_ROUTES = {
  'g>o': '/journal', // Today (overview) — NEW primary alias
  'g>p': '/journal/trades?seg=open', // Open positions (was `positions`)
  'g>j': '/journal/trades?seg=closed', // Closed Trades (was `journal`)
  'g>a': '/journal/calendar', // Calendar (own top tab)
  'g>n': NOTEBOOK_PATH, // Notebook (own top tab)
  'g>y': '/journal/insights', // Insights (was `analytics`)
  'g>t': '/journal/accounts', // Accounts
  'g>k': '/journal/compass', // Compass (paid-gated — see PAID_HOTKEY_CHORDS)
  'g>c': '/journal/community', // Community
}

// Chords whose destination is paid-only. A free user firing one is a no-op
// (mirrors the disabled Compass nav teaser — never routes to a blank surface).
export const PAID_HOTKEY_CHORDS = new Set(['g>k'])

/** Tier 2 re-review R1-1. Rendered beside the page INSIDE its Suspense boundary, so it commits only when the page
 *  has (never during the chunk's fallback). By its passive effect the page's own layout effects have run, and a list
 *  toolbar has registered its "Journal tools" door; when none has, the page offers no door at this address. */
function ListDoorProbe({ at, onDoorless }) {
  useEffect(() => {
    if (!journalToolsDoorMounted()) onDoorless(at)
  }, [at, onDoorless])
  return null
}

/** Every window that opens from the Journal is given the Journal's look, whichever file opens it (components/windowLook.js). */
export default function JournalLayout() {
  return <SheetSkin.Provider value={JOURNAL_WINDOW}><JournalShell /></SheetSkin.Provider>
}

function JournalShell() {
  const isPaid = useIsPaid()
  // Best-effort refresh of broker-synced trades when the journal opens
  // (server-side cooldown keeps it cheap; no-op if broker sync unconfigured).
  // The change signal: an open page refreshes itself when the member's journal data
  // changes (a sync, an import, another device). The on-open sync asks it to look again
  // once the sync has had time to land.
  const { recheck: recheckJournalData } = useJournalDataVersion({ enabled: useFeatureFlag('dataSignal') })
  useBrokerSync(recheckJournalData)
  // Instant fills: opening/focusing the journal polls Recent Orders NOW so a
  // trade placed a minute ago is already here (budget-shared with the
  // background sweep; market hours only).
  useInstantFills({ enabled: isPaid })
  const { settings, isLoading, error, save, refresh: refreshSettings, accountName, noSpecificAccount, noAccountReason } = useJ2Settings()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const { pathname } = location
  const compactHeader = isCompactHeaderRoute(pathname)
  // Notebook simplify: on the Notebook, on the desktop tier (>= 1025 px), the header is the six section tabs and
  // Help only. Log trade, the account selector, Generate report, the settings gear and More are not rendered there
  // (they stay on every other Journal page). The touch tier (<= 1024) keeps today's header and its "Journal tools" fold.
  const quietHeader = useIsDesktop() && compactHeader
  // D2 (D-1): the phone Notebook's header tools, folded until asked for.
  const [toolsOpen, setToolsOpen] = useState(false)
  // Fix round 1 (M-1): folded again on every route change. JournalLayout stays
  // mounted across /journal/*, so without this the member who opened the tools to
  // reach More -> Accounts came back to the Notebook with the full 257 px header.
  // (React's "adjust state when a value changes" pattern -- no effect, no flash.)
  const [toolsPath, setToolsPath] = useState(pathname)
  if (toolsPath !== pathname) {
    setToolsPath(pathname)
    setToolsOpen(false)
  }

  const [showSettings, setShowSettings] = useState(false)
  const [shortcuts, setShortcuts] = useState(null)   // the tab its window opens on: 'journal' or 'chart'
  const [showNewAccount, setShowNewAccount] = useState(false)
  const [showReport, setShowReport] = useState(false)
  // Header overflow: Community + Accounts are NOT primary nav items (A5) — they
  // live here so the primary rail stays exactly 5. The routes still exist (A2).
  const [showMore, setShowMore] = useState(false)
  // ⭐ W2-C1: what UCT Agent may read and write here (recent notes; create a note through the Notebook's own path)
  useJournalAgentHost()

  const openSettings = useCallback(() => setShowSettings(true), [])
  // what a page inside is given: the settings, and the way to open them ("Add some" beside a trade's empty tags)
  const outlet = useMemo(() => ({ settings, openSettings }), [settings, openSettings])

  // Tier 2 fix round 1 (review Important 1): while the Notebook list offers "Journal tools" in its own ⋯ menu, the
  // folded phone header takes no row (lib/journalToolsDoor.js); that row opens the tools here, focus on the toggle.
  const toolsDoor = useSyncExternalStore(subscribeJournalToolsDoor, journalToolsDoorMounted, () => false)
  const toolsToggleRef = useRef(null)
  const helpBtnRef = useRef(null)
  // ...and from the FIRST paint on the list's own address, before the list has mounted (no fold after a paint).
  // Notebook simplify, Task 5: the bare address IS the list (the Notebook opens on it), so it folds from the first
  // paint there too; only the Daily brief (`?view=today`) and an open note are not the list.
  const onListAddress = isNotebookListAddress(pathname, location.search, NOTEBOOK_PATH)
  // Tier 2 re-review R1-1: the first-paint fold is a PROMISE that the list's ⋯ will offer "Journal tools". When the
  // page under it has rendered and offers no door (an error state, a missing list, anything without the list
  // toolbar), the promise is released for this address, so the tools are never stranded (ListDoorProbe, below).
  const [doorlessAt, setDoorlessAt] = useState(null)
  // Final polish (WebKit at 390 px): an open note folds the header too -- its ⋯ carries "Journal tools" (NoteEditorPage).
  const onNoteAddress = isNotebookNoteAddress(pathname, location.search, NOTEBOOK_PATH)
  const holdListFold = (onListAddress || onNoteAddress) && doorlessAt !== location.key
  // A note whose door went away after it was there (its load failed: the missing-note and failure pages have no ⋯)
  // releases the fold for this address, so the tools are never stranded.
  const hadDoorRef = useRef(false)
  useEffect(() => {
    if (toolsDoor) { hadDoorRef.current = true; return }
    if (hadDoorRef.current && onNoteAddress) { hadDoorRef.current = false; setDoorlessAt(location.key) }
  }, [toolsDoor, onNoteAddress, location.key])
  useEffect(() => {
    const onOpen = () => {
      setToolsOpen(true)
      // on the boards the Notebook's "Trade journal tools" row opens the bar's More menu
      requestAnimationFrame(() => { if (toolsToggleRef.current) toolsToggleRef.current.focus(); else helpBtnRef.current?.click() })
    }
    window.addEventListener(OPEN_JOURNAL_TOOLS_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_JOURNAL_TOOLS_EVENT, onOpen)
  }, [])

  // S14: the header's Help button is THE Help button on Journal pages, and this page's shortcut sheet is what the
  // menu's "Keyboard shortcuts" row opens.
  // Its windows open on <body>, outside this page's own element: this mark is how they get the Journal's buttons and
  // dark form controls too (JournalLayout.module.css).
  useEffect(() => {
    const root = document.documentElement
    root.setAttribute('data-journal-page', '')
    return () => root.removeAttribute('data-journal-page')
  }, [])
  // Who has the keyboard once a button is switched off or gone (lib/keyboardKept.js). Later than the page: it is not needed to draw it.
  useEffect(() => {
    let [left, stop] = [false, null]
    import('./lib/keyboardKept').then((m) => { if (!left) stop = m.default() }).catch(() => {})
    return () => { left = true; stop?.() }
  }, [])
  useEffect(() => registerHelpHost(), [])
  // (`?` reaches the chart of a board too, which asks for its own keys here: the window that is opening stays as it is)
  useEffect(() => registerShortcutsHost((tab) => setShortcuts((now) => now || (tab === 'chart' ? tab : 'journal'))), [])
  const openHelp = useCallback(() => {
    if (feedbackMenuMounted()) openFeedback('menu', helpBtnRef.current, { toggle: true })
    else navigate(SUPPORT_PATH)
  }, [navigate])
  // On the boards everything the old header held is in the bar's one More menu. A phone has no keys to list.
  const phone = useIsPhone()
  const boardsMenu = useMemo(() => ({
    newAccount: () => setShowNewAccount(true),
    items: [
      // `asked`: the open board's dates and filter (board/JournalWorkspace.jsx), so that Insights counts the trades the board counted
      { label: 'All insights', icon: 'chart', run: (_, asked = '') => navigate(`/journal/insights${asked}`) },
      { label: 'Accounts', icon: 'user', run: () => navigate('/journal/accounts') },
      { label: 'Community', icon: 'community', run: () => navigate('/journal/community') },
      { label: 'Generate report', icon: 'document', run: () => setShowReport(true) },
      { label: 'Account settings', icon: 'gear', run: () => setShowSettings(true) },
      ...(phone ? [] : [{ label: 'Keyboard shortcuts', icon: 'info', run: () => setShortcuts('journal'), line: true }]),
      { label: 'Help', icon: 'book', run: openHelp, line: phone },
    ],
  }), [navigate, phone, openHelp])
  const closeSettings = useCallback(() => setShowSettings(false), [])

  // Wave 13 (13Q-4): the 6-item primary nav (Today/Trades/Calendar/Notebook/
  // Insights/Compass) becomes ONE Tab stop, with Arrow keys (Left/Right — a
  // horizontal tab row) + Home/End moving focus among the items. The 13Q
  // click-budget instrument found that reaching anything past this bar (and
  // past NavBar's own, separately-fixed, left rail) cost a full forward Tab
  // walk through every item one at a time — docs/notebook/wave13-13q2.md §4.
  // No role, label, route or visible order changes: `renderItem`'s existing
  // <NavLink>/<button disabled> elements only gain tabIndex/data-roving-item/
  // onFocus from `itemProps`.
  const primaryNav = PRIMARY_NAV
  const onBoards = useJournalWorkspace()
  useOnePage('/journal', onBoards)      // the boards are one page: opening another never rebuilds it
  const { containerProps: primaryNavRovingProps, itemProps: primaryNavItemProps } =
    useRovingTabIndex({ orientation: 'horizontal' })

  // One-shot, flag-gated localStorage migration (Task A6). No-op for P4 (surfaces
  // regroup the SAME components, so every pref key still resolves) — the real
  // column-merge migration lands in P5. Idempotent + non-destructive, so running
  // on every JournalLayout mount is safe.
  useEffect(() => {
    runJ2LocalStorageMigrations()
  }, [])

  // The `?` header button + Shift+? both open the cheat sheet (kept from
  // JournalTwoRoot).
  // ⛔⛔ A2R-04 (a11y second review, 2026-10-01): this was `'shift+/'`, and it
  // NEVER fired. react-hotkeys-hook v5 matches a hotkey string against
  // `event.code` (physical key), not `event.key` (the character produced) —
  // it parses "shift+/" into the literal token "/", but a real Shift+/
  // keydown carries `code: "Slash"`, which the library's own `K()` reduces to
  // "slash", not "/". "/" and "slash" never compare equal, so the handler was
  // provably unreachable from any keyboard, confirmed by replaying the
  // library's own parse+match functions against a real `{code:"Slash",
  // key:"?", shiftKey:true}` event. `'shift+slash'` names the SAME physical
  // key the way the library's own code-based matching expects, and does
  // match. (The library's documented escape hatch for a shifted character is
  // `{ useKey: true }` against `event.key`; `shift+slash` needs no option
  // change and is what the rest of this file's punctuation-free chords
  // already assume.)
  useHotkeys('shift+slash', () => setShortcuts((now) => (now ? null : 'journal')), { preventDefault: true })

  // Legacy `g>` chords → navigation aliases (Task A4). Each routes to the new
  // surface that replaced its old tab. useHotkeys must be called unconditionally
  // and in a stable order, so the chords are enumerated explicitly (one hook per
  // chord) rather than mapped over at render time. The handler resolves the route
  // from the pure HOTKEY_ROUTES map and honors the paid gate for Compass.
  const goToChord = useCallback(
    (chord) => {
      const to = HOTKEY_ROUTES[chord]
      if (!to) return
      if (PAID_HOTKEY_CHORDS.has(chord) && !isPaid) return // Compass stays locked
      navigate(to)
    },
    [navigate, isPaid],
  )
  useHotkeys('g>o', () => goToChord('g>o'))
  useHotkeys('g>p', () => goToChord('g>p'))
  useHotkeys('g>j', () => goToChord('g>j'))
  useHotkeys('g>a', () => goToChord('g>a'))
  useHotkeys('g>n', () => goToChord('g>n'))
  useHotkeys('g>y', () => goToChord('g>y'))
  useHotkeys('g>t', () => goToChord('g>t'))
  useHotkeys('g>k', () => goToChord('g>k'))
  useHotkeys('g>c', () => goToChord('g>c'))

  // Permanent `?j2tab=` redirect shim (Task A3). Under the v5 shell ONLY (v8's
  // JournalTwoRoot handles ?j2tab= natively), intercept any legacy deep-link and
  // Navigate to the mapped nested route, preserving the FULL querystring
  // (sc_* scope params, ins= sub-nav, note=, …). This runs BEFORE the Outlet
  // (Today) renders, so `/journal?j2tab=analytics` lands on /journal/insights
  // instead of flashing Today. No loop: the redirect target has no j2tab, so the
  // next render falls through to the normal shell. All hooks above are called
  // unconditionally — this is a conditional RETURN, not a conditional hook.
  if (searchParams.has('j2tab')) {
    const target = mapJ2TabToRoute(searchParams)
    if (target) return <Navigate to={`${target.path}${target.search}`} replace />
  }

  const dialogs = (
    <WindowGuard open={`${showSettings} ${showNewAccount} ${showReport} ${shortcuts}`}
      onClose={() => { setShowSettings(false); setShowNewAccount(false); setShowReport(false); setShortcuts(null) }}>
      {showSettings && settings && (
        <Suspense fallback={null}>
          <PortfolioSettingsModal
            settings={settings}
            onSave={save}
            onClose={closeSettings}
            accountName={accountName}
            noSpecificAccount={noSpecificAccount}
            noAccountReason={noAccountReason}
          />
        </Suspense>
      )}

      {showNewAccount && (
        <Suspense fallback={null}>
          <NewAccountModal onClose={() => setShowNewAccount(false)} />
        </Suspense>
      )}

      {showReport && (
        <Suspense fallback={null}>
          <GenerateReportModal onClose={() => setShowReport(false)} />
        </Suspense>
      )}

      <ShortcutCheatSheet open={!!shortcuts} first={shortcuts} onClose={() => setShortcuts(null)} page={pageSection(pathname)} />
    </WindowGuard>
  )

  if (onBoards) {
    return (
      <div className={styles.root} data-boards="">
        <h1 className="sr-only">{compactHeader ? 'Notebook' : 'Trade Journal'}</h1>
        {error && <LoadFailed what="your journal settings" error={error} onRetry={refreshSettings} />}
        <TrialBanner />
        <J2PriceProvider><TileCardSkin.Provider value="signature">
          <div className={styles.content}>
            {/* a trade's or a day's own page (/journal-2-0/...) brings its own */}
            {pathname.startsWith('/journal/') || pathname === '/journal' ? <RouteFocusTarget /> : null}
            <Suspense fallback={<div className={styles.surfaceFallback}>Loading…</div>}>
              <JournalWorkspace settings={settings} menu={boardsMenu} moreRef={helpBtnRef}
                page={<Guard name="this page" resetKey={location.key}><Suspense fallback={<div className={styles.surfaceFallback}>Loading…</div>}><Fragment key={pathname}><Outlet context={outlet} /></Fragment></Suspense></Guard>} />
            </Suspense>
          </div>
        </TileCardSkin.Provider></J2PriceProvider>
        {dialogs}
      </div>
    )
  }

  return (
    <div
      className={styles.root}
      data-compact-header={compactHeader ? 'true' : undefined}
      data-quiet-header={quietHeader ? 'true' : undefined}
      data-tools-open={toolsOpen ? 'true' : undefined}
      data-tools-door={compactHeader && (toolsDoor || holdListFold) ? 'true' : undefined}
    >
      <div className={styles.header}>
        <h1 className={styles.heading}><UIcon name="journal" size={18} style={{ verticalAlign: '-3px', marginRight: 8 }} />{compactHeader ? 'Notebook' : 'Trade Journal'}</h1>
        <nav
          className={`${styles.nav} ${styles.navDesktop}`}
          aria-label="Journal sections"
          {...primaryNavRovingProps}
        >
          {primaryNav.map((item) => {
            const locked = item.paidOnly && !isPaid
            // in the phone apps a locked surface is left out (App Store 3.1.1 / 3.1.3(b), owner decision 2026-12-22)
            if (locked && !canSellOnWeb()) return null
            if (locked) {
              return (
                <button
                  key={item.to}
                  type="button"
                  disabled
                  className={`${styles.navItem} ${styles.navItemLocked}`}
                  data-locked="true"
                  title="Compass — upgrade to unlock AI coaching"
                  {...primaryNavItemProps(item.to, { disabled: true })}
                >
                  <UIcon name={item.icon} size={16} />
                  {item.label}
                  <span className={styles.lockBadge} aria-hidden="true">
                    <UIcon name="lock" size={13} />
                  </span>
                </button>
              )
            }
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `${styles.navItem} ${isActive ? styles.navItemActive : ''}`
                }
                {...primaryNavItemProps(item.to)}
              >
                <UIcon name={item.icon} size={16} />
                {item.label}
              </NavLink>
            )
          })}
        </nav>
        <div className={styles.headerRight}>
          <AgentDockButton />
          {/* Persistent "+ Log trade" — the primary write affordance, on every
              surface (A5). Owns its own add-position / add-trade modals.
              S12 + VIS-4 (audit 2026-11-05, V4 / issue 14): on the Notebook it folds into the
              "Journal tools" disclosure below (the header's ⋯ there), so a phone's first screen is
              notes; off the Notebook it stays here. On a wider screen the fold is `display:
              contents`, so it still sits in the row. */}
          {!compactHeader && !quietHeader && <LogTradeButton />}
          {/* D2 (D-1): shown only on the Notebook route at <=640 px (the
              stylesheet decides the width). A disclosure, not a menu: the
              controls it reveals are the header's own, unchanged. */}
          {compactHeader && (
            <button
              type="button"
              ref={toolsToggleRef}
              className={styles.toolsToggle}
              onClick={() => {
                // Closed with the door on screen, the folded header takes no row: focus goes back to the door's ⋯.
                if (toolsOpen && toolsDoor) requestAnimationFrame(() => document.querySelector('[data-journal-tools-door]')?.focus())
                setToolsOpen((x) => !x)
              }}
              aria-expanded={toolsOpen}
              aria-controls="journal-header-tools"
              data-journal-tools-toggle=""
            >
              {/* Simplify pass 2 (A9): named as the ⋯ rows that open it are, so the door and the room agree. */}
              Trade journal tools
              <UIcon name={toolsOpen ? 'chevronUp' : 'chevronDown'} size={14} gold={false} aria-hidden="true" />
            </button>
          )}
          {/* `display: contents` everywhere except a folded phone header, so the
              controls stay flex items of this row (and the More menu keeps the
              row as its anchor on a phone). */}
          <div id="journal-header-tools" className={styles.headerTools}>
          {compactHeader && !quietHeader && <LogTradeButton />}
          {/* S14 (audit 2026-11-05, details #3-#5): ONE Help menu. This was the keyboard-shortcuts "?", a second
              "?" beside the app's corner one with a different job. It now opens THE Help menu (FeedbackWidget's:
              Search help, Quick answers, Keyboard shortcuts, Tours, Send feedback), and while it is on screen the
              corner "?" steps aside (registerHelpHost), so exactly one "?" shows. Shift+? still opens the
              shortcuts directly. With the touch hub up there is no menu to open (Layout does not mount it), so the
              press goes to the Support page instead of doing nothing. */}
          <button
            ref={helpBtnRef}
            type="button"
            className={styles.shortcutsBtn}
            onClick={openHelp}
            aria-label="Help"
            aria-haspopup="menu"
            title="Help (Shift + ? for keyboard shortcuts)"
            data-journal-help=""
          >
            <kbd className={styles.headerKbd}>?</kbd>
          </button>
          {!quietHeader && <Suspense fallback={<span className={styles.accountHold} aria-hidden="true" />}><AccountSelector onNewAccount={() => setShowNewAccount(true)} /></Suspense>}
          {!quietHeader && <button
            type="button"
            className={styles.shortcutsBtn}
            onClick={() => setShowReport(true)}
            aria-label="Generate report"
            title="Generate report (Ctrl/⌘+P after)"
          >
            <UIcon name="document" size={16} />
          </button>}
          {!quietHeader && <button
            type="button"
            className={styles.settingsPill}
            onClick={openSettings}
            disabled={isLoading}
            aria-label="Open portfolio settings"
            title="Settings (current account)"
          >
            <span className={styles.gearIcon} aria-hidden="true"><UIcon name="gear" size={16} /></span>
          </button>}

          {/* Overflow "More" — Community + Accounts (not primary nav; A5). Real
              <NavLink>s so they stay first-class routes, just off the main rail. */}
          {!quietHeader && <div className={styles.moreWrap}>
            <button
              type="button"
              className={styles.shortcutsBtn}
              onClick={() => setShowMore((x) => !x)}
              aria-haspopup="menu"
              aria-expanded={showMore}
              aria-label="More"
              title="More — Community, Accounts"
            >
              <UIcon name="more" size={16} />
            </button>
            {showMore && (
              <>
                <div
                  className={styles.menuBackdrop}
                  onClick={() => setShowMore(false)}
                  aria-hidden="true"
                />
                <div className={styles.menu} data-testid="j2-more-menu">
                  <NavLink
                    to="/journal/community"
                    className={styles.menuItem}
                    onClick={() => setShowMore(false)}
                  >
                    <UIcon name="community" size={14} aria-hidden="true" />
                    Community
                  </NavLink>
                  <NavLink
                    to="/journal/accounts"
                    className={styles.menuItem}
                    onClick={() => setShowMore(false)}
                  >
                    <UIcon name="user" size={14} aria-hidden="true" />
                    Accounts
                  </NavLink>
                </div>
              </>
            )}
          </div>}
          </div>
        </div>
      </div>

      {/* A failed settings read says so in member words with Try again (it printed the raw error text). */}
      {error && <LoadFailed what="your journal settings" error={error} onRetry={refreshSettings} />}

      {/* trial notice — renders only for users inside their trial window
          (null for free/paid/admin). A single slim chip, not a new control band. */}
      <TrialBanner />


      {/* Phone section nav (Task B5): a top segmented scroller of the same 5
          surfaces, shown ONLY on phone (the desktop rail above hides via CSS).
          A TOP nav — NOT a second fixed bottom bar — so it never collides with
          the app-wide MobileTabBar. Always mounted; CSS decides where it shows. */}
      <JournalMobileNav compact={compactHeader} />

      {/* Shared J2 price provider (Task A6): a STABLE base subscription to the
          browser-wide SSE pool for the current account's open positions, held
          across intra-journal surface switches (the provider mounts here, not
          per-surface, so navigating Today↔Trades↔Insights never rebuilds the
          socket). Additive — the tabs' own useRealtimePrices callers still work
          via the same pool; surfaces MAY read prices via useJ2Prices(). */}
      <J2PriceProvider><TileCardSkin.Provider value="signature">
        <div className={styles.content}>
          {/* Finish program, lane KEYS: where focus lands after an in-app navigation between
              Journal pages (lib/routeFocus.jsx). Directly before the page, after the header. */}
          <RouteFocusTarget />
          <Suspense fallback={<div className={styles.surfaceFallback}>Loading…</div>}>
            <Outlet context={outlet} />
            {(onListAddress || onNoteAddress) && <ListDoorProbe at={location.key} onDoorless={setDoorlessAt} />}
          </Suspense>
        </div>
      </TileCardSkin.Provider></J2PriceProvider>

      {dialogs}

    </div>
  )
}
