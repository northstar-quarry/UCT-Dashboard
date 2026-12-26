import { Suspense, useContext, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import lazy from '../utils/lazyWithRetry'
import { SkeletonTable } from '../components/Skeleton'
import ErrorBoundary from '../components/ErrorBoundary'
import UIcon from '../components/ui/UIcon'
import { useInTerminalPanel, usePanelFreshness } from '../components/terminal'
import styles from './Screener.module.css'
import focusMenus from './screener/focus/FocusMenus.module.css'
import { AuthContext } from '../context/AuthContext'
import HowToChecklist from '../components/howTo/HowToChecklist'
import { useIsPhone, useIsTablet } from '../hooks/useBreakpoint'
import { useScreenerWorkspaceFlag } from './screener/workspace/workspaceFlag'

// Each mode is its own chunk: a member downloads only the layout they render (the Focus layout
// is every member's page; the older one is left to a widget, a terminal panel and the flag's off side).
const FocusScreener = lazy(() => import('./screener/focus/FocusScreener'))
// Through doors of their own: this chunk would otherwise carry the names of all their files, and a phone loads it.
const ScannerShell = lazy(() => import('./screener/shell/door').then(m => m.open()))
const ScreenerWorkspace = lazy(() => import('./screener/workspace/door').then(m => m.open()))
const loadOptionBoards = () => import('./screener/workspace/door').then(m => m.options())
// The Options tab is one press away from most visits, and most never press it: it loads as the pointer reaches the tab.
const loadOptions = () => import('./screener/options/OptionsScreener')
const OptionsScreener = lazy(loadOptions)
const PhoneWorkspace = lazy(() => import('./screener/workspace/phone/door').then(m => m.open()))

// ── ScannerShell error fallback — defense-in-depth (the stress-sweep's
// blank-root finding traced to the SPA's static asset delivery, not a React
// escape — see project_screener_deep_work_2026_08_21.md — but a render throw
// INSIDE ScannerShell is still possible and had no boundary of its own
// before this).
// `onRetry` bumps a key one level up, remounting both this boundary and the
// shell fresh — mirrors the `key={openSeq}` idiom in Calendar.jsx/CatalystFlow.jsx. ─
function ScannerShellErrorFallback({ onRetry }) {
  return (
    <div style={{
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: '320px',
      padding: '24px',
      textAlign: 'center',
      color: 'var(--text-muted)',
      fontSize: '13px',
      gap: '12px',
    }}>
      <p style={{ margin: 0 }}>Screener hit an error.</p>
      <button
        onClick={onRetry}
        style={{
          background: 'var(--ut-gold)',
          color: 'var(--bg)',
          border: 'none',
          padding: '8px 16px',
          borderRadius: '4px',
          fontSize: '12px',
          fontWeight: 600,
          cursor: 'pointer',
          letterSpacing: '0.3px',
        }}
      >
        Retry
      </button>
    </div>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────
//
// ⛔ THIS PAGE IS THE SCANNER NOW — there is no tab strip, because there is
// nothing to switch between. The Candidate Board (the 7 AM pre-market setup
// scan) and Live Scan retired 2026-08-29; the owner writes screens in
// ScannerShell instead. See project_live_scan_retirement_2026_08_29.
//
// ⛔⛔ THE 7 AM SCAN ITSELF IS UNTOUCHED AND MUST STAY THAT WAY. `candidates.json`
// still feeds the morning wire's top-picks pool (Source 1), `build_prompt`'s
// SCREENED CANDIDATES block, `voice_market_tools.get_scanner_candidates`, and
// bar warming. This page stopping its `/api/candidates` fetch is the ONLY thing
// that changed — do not read the absence of a UI here as the feed being dead.
//
// ⚠️ AND THAT FETCH WAS LOAD-BEARING IN ONE PLACE, WHICH IS WHY THIS COMMIT ALSO
// TOUCHES THE WARMERS: `/api/candidates` fired `warm_bars_async` as a side
// effect, and it was the ONLY candidate warming that actually worked —
// `bars_prewarm` and `bars_seeder` both read the envelope as if it were the
// buckets and warmed zero. They were pointed at `engine.candidate_rows()` in
// the same change, so removing this page LOSES no warming.
//
// ⭐ COV-02/03 — THE ONE EXCEPTION TO "NO TAB STRIP": while `options_screener_enabled` rides
// the auth payload, the full page grows a two-button strip, Stocks | Options. Flag absent (the
// default), the page renders the same DOM as before (rail: OptionsScreener.test.jsx). `useContext` rather than `useAuth`
// so the page still renders outside an AuthProvider (its own tests, embedded widgets).
// The embedded (Charts widget) mode never shows the strip.
export default function Screener({ embedded = false }) {
  const [shellKey, setShellKey] = useState(0)
  // The terminal's SCR panel header already names the screener; its page title steps aside.
  const inPanel = useInTerminalPanel()
  const optionsOn = useContext(AuthContext)?.optionsScreenerEnabled === true && !embedded
  // UCT Terminal's OSCR "Full page" link deep-links here with `?tab=options` (functions.js)
  // so the member lands on the tab they asked for rather than always Stocks. Read once, at
  // mount, as the initial tab — the in-page strip still owns the tab after that (never
  // re-synced from the URL on every render, which would fight the strip's own clicks).
  const [searchParams, setSearchParams] = useSearchParams()
  const [mode, setMode] = useState(() => (searchParams.get('tab') === 'options' ? 'options' : 'stocks'))
  const showOptions = optionsOn && mode === 'options'
  // A terminal panel's header says where the numbers come from; the lists under it say which day they are of.
  usePanelFreshness({ source: showOptions ? 'UCT, computed from Massive options data' : 'UCT nightly stock data' })
  // Owner-only Focus layout (SCREENER_FOCUS_LAYOUT_ENABLED). Never in an embedded widget or a terminal panel.
  // Phones (<=640) are admitted only behind SCREENER_FOCUS_PHONE_ENABLED (spec 2026-10-16 s3);
  // with that flag off (or at `admin` for a member, who reads false) a phone keeps the ResultCards page.
  const isPhone = useIsPhone()
  const auth = useContext(AuthContext)
  const focusOn = auth?.screenerFocusLayoutEnabled === true && !embedded && !inPanel
    && (!isPhone || auth?.screenerFocusPhoneEnabled === true)

  // The boards of widgets (SCREENER_WORKSPACE_ENABLED) take the Focus layout's place. A tablet and a phone have boards
  // of their own, so turning into one starts afresh.
  const workspaceOn = useScreenerWorkspaceFlag() && focusOn
  const tier = useIsTablet() ? 'tablet' : null
  // On a computer the Options side is boards too, in the same workspace (workspace/sides.js). Everywhere else it is the
  // page it has been.
  const optionBoards = optionsOn && workspaceOn && !isPhone && tier === null
  const optionPage = showOptions && !optionBoards
  // The side goes in the address, so a reload and a bookmark open on it.
  const pickMode = k => {
    setMode(k)
    if (optionBoards && k !== mode) setSearchParams(q => { const next = new URLSearchParams(q); if (k === 'options') next.set('tab', k); else next.delete('tab'); return next }, { replace: true })
  }

  const containerCls = `${styles.containerFull} ${embedded ? styles.pageEmbedded : ''}`.trim()
  const showHeading = !embedded && !inPanel && !focusOn
  // 2026-11-16 (UCT Signature): in the Focus layout the Stocks | Options switch is the first thing
  // on the layout's own top bar (`modeTabs`), so the Stocks tab has ONE bar. The Options tab has
  // no top bar of its own: there the switch keeps a slim bar to itself.
  const modeTabs = optionsOn ? (
    <div role="tablist" aria-label="Screener mode" className={focusMenus.modeTabs}>
      {[['stocks', 'Stocks'], ['options', 'Options']].map(([k, label]) => (
        <button key={k} type="button" role="tab" aria-selected={mode === k} onPointerEnter={k === 'options' ? () => { (optionBoards ? loadOptionBoards : loadOptions)().catch(() => {}) } : undefined} onClick={() => pickMode(k)} className={focusMenus.modeTab}>{label}</button>
      ))}
    </div>
  ) : null
  // So the Focus layout draws no header here at all. Everywhere else (the old page, an embedded
  // widget, a terminal panel) the header renders as before, even when empty: its min-height is
  // part of those layouts.
  const showHeader = !focusOn

  return (
    <div className={containerCls}>
      {showHeader && <div className={styles.headerFull}>
        {showHeading && (
          <h1 className={styles.heading}>
            <UIcon name="screener" size={20} style={{ verticalAlign: '-3px', marginRight: 8 }} />
            Screener
          </h1>
        )}
        {optionsOn && modeTabs}
      </div>}

      {/* FT-046: renders nothing unless HOW_TO_CHECKLISTS_ENABLED is on AND the owner
          approved this surface's copy (components/howTo). Full page only. The Focus layout
          carries the Stocks checklist under its ? menu ("How to use this screen"), so the
          bar steps aside there; the Options tab keeps it. */}
      {focusOn && optionPage && <div className={focusMenus.modeBar}>{modeTabs}</div>}

      {!embedded && !(focusOn && !optionPage) && (
        <HowToChecklist surface={showOptions ? 'screener.options' : 'screener.stocks'} />
      )}

      {optionPage && (
        <ErrorBoundary key={shellKey} fallback={<ScannerShellErrorFallback onRetry={() => setShellKey(k => k + 1)} />}>
          <Suspense fallback={<SkeletonTable rows={12} cols={6} />}><OptionsScreener /></Suspense>
        </ErrorBoundary>
      )}

      {!optionPage && (
        <ErrorBoundary
          key={shellKey}
          fallback={<ScannerShellErrorFallback onRetry={() => setShellKey(k => k + 1)} />}
        >
          <Suspense fallback={<SkeletonTable rows={12} cols={6} />}>
            {workspaceOn ? (isPhone ? <PhoneWorkspace modeTabs={modeTabs} /> : <ScreenerWorkspace key={tier || 'desktop'} tier={tier} modeTabs={modeTabs} side={optionBoards ? mode : 'stocks'} onSide={optionBoards ? pickMode : null} />)
              : focusOn ? <FocusScreener modeTabs={modeTabs} /> : <ScannerShell embedded={embedded} />}
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  )
}
