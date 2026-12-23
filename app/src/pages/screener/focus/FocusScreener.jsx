// FocusScreener — the Focus layout's orchestrator (spec 2026-10-13): one top bar,
// a slim results list, one big chart that follows the selection. Table mode is
// today's page (ScannerShell), unchanged, under a slim bar that only switches back.
//
// The two modes never run at once: each owns its own useScreenSpec, and both
// read the working screen from the URL on mount, so a screen built in one mode
// is the screen the other opens on.
import { Suspense, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { AuthContext } from '../../../context/AuthContext'
import { scanErrorText } from '../shell/scanErrorText'
import FlaggedActions from '../shell/FlaggedActions'
import { SkipLinkPortal, SkipLink } from '../../../components/skipLinks'
import Sheet from '../../../components/mobile/Sheet'
import MethodologyPanel from '../../../components/screener/MethodologyPanel'
import StructureProvenance from '../../../components/screener/StructureProvenance'
import { approvedChecklist } from '../../../components/howTo/howToChecklists'
import HowToChecklist from '../../../components/howTo/HowToChecklist'
import useScreenerHubSection from '../../../hub/sections/screenerSection'
import { useHubEligible } from '../../../hub/useHubActive'
import FocusTopBar, { ModeSwitch } from './FocusTopBar'
import ScreenMenu from './ScreenMenu'
import FiltersDrawer from './FiltersDrawer'
import SaveMenu from './SaveMenu'
import MoreMenu from './MoreMenu'
import HelpMenu from './HelpMenu'
import Menu, { MenuItem, MenuHeading } from './Menu'
import DataReceipt from './DataReceipt'
import ResultList from './ResultList'
import { capToTopN } from './counts'
import ChartPane from './ChartPane'
import PhoneChartSheet from './PhoneChartSheet'
import { MQ } from '../../../styles/breakpoints'
import { ListSkeleton, EmptyState, ErrorState } from './FocusStates'
import QuickControls from './QuickControls'
import { RS_SCREENS_COLUMNS } from './rsScreens'
import useScanBoard from './board/useScanBoard'
import { hasWidget, rowsOf, shareable, MAX_NAME } from './board/boardModel'
import { publishLayout, listCommunity, toReview } from './board/communityApi'
import { BoardMenu, BoardEditBar } from './board/BoardMenu'
import { ScreenTabs, ScreenSidebar } from './board/ScreenNav'
import DetailsCard from './board/DetailsCard'
import boardStyles from './board/Board.module.css'
import { RsHeaderLine, RsFirstVisit, RsEmptyState, RsMarketLine } from './RsScreenParts'
import WhyNotHere from './WhyNotHere'
import { useShortcutsSheet } from './useShortcutsSheet'
import lazy from '../../../utils/lazyWithRetry'
import { SkeletonTable } from '../../../components/Skeleton'
import styles from './FocusScreener.module.css'
import menuStyles from './FocusMenus.module.css'
import { useScreenerAgentHost } from '../../../agent/hosts/usePageAgentHosts'
import useFocusScreen, { COMPANY_KEY, DENSITY_KEY, readLS, writeLS } from './useFocusScreen'

// The scan board's grid (react-grid-layout) loads only for a member who has the board.
const ScanBoard = lazy(() => import('./board/ScanBoard'))
const CommunityLayouts = lazy(() => import('./board/CommunityLayouts'))
// The scan board keeps List and Charts on the view switch (owner, 2026-11-17: no table and no
// heat map as options); Table and Map still open from the More menu.
const BOARD_MODES = ['list', 'grid']
const isDesktopNow = () => typeof window !== 'undefined' && window.matchMedia?.(MQ.desktop)?.matches === true
const isTabletNow = () => typeof window !== 'undefined' && window.matchMedia?.(MQ.tablet)?.matches === true
// Who gets the scan board, and which one: 'desktop', 'tablet' (its own switch on top of the
// board's, its own presets and stored layout) or null (a phone, and anyone without the flag).
const boardTierNow = auth => (auth?.screenerScanBoardEnabled !== true ? null
  : isDesktopNow() ? 'desktop'
    : auth?.screenerScanBoardTabletEnabled === true && isTabletNow() ? 'tablet' : null)
const MODE_KEY = 'uct.screener.layout'
// Phones (spec 2026-10-16 s3): "sheet or in place" is decided at TAP time, never from a hook
// seeded at mount (useMediaQuery is stale at first paint in a fixed mobile context).
const isPhoneNow = () => typeof window !== 'undefined' && window.matchMedia?.(MQ.phone)?.matches === true
// The history entry the chart sheet pushes, so the browser or hardware Back closes the sheet
// instead of leaving the Screener.
const SHEET_MARK = 'uctFocusChartSheet'
// Table mode is today's page, loaded only when a member switches to it (List never ships it).
const ScannerShell = lazy(() => import('../shell/ScannerShell'))
// The Charts view (the /charts Multi-Chart grid), likewise loaded only when a member opens it.
const ScreenerChartGrid = lazy(() => import('./ScreenerChartGrid'))
const ScreenerHeatMap = lazy(() => import('./ScreenerHeatMap'))

// `modeTabs`: the page's Stocks | Options switch (Screener.jsx), or null for a member without
// Options. It is the first thing on the top bar, so the page has ONE bar; Table mode has no top
// bar of its own, so there it gets a slim bar to itself.
export default function FocusScreener({ modeTabs = null }) {
  const [storedMode, setMode] = useState(() => {
    const m = readLS(MODE_KEY, 'list')
    return m === 'table' || m === 'grid' || m === 'map' ? m : 'list'
  })
  // The scan board (owner ruling 2026-11-17: no Table and no Map as options): a Table or Map view
  // remembered from an earlier visit does not decide where the page opens, the board does. Either
  // still opens from the More menu, for that visit (`picked`).
  const boardTier = boardTierNow(useContext(AuthContext))
  const boardOn = !!boardTier
  const [picked, setPicked] = useState(false)
  const onMode = useCallback(m => { setPicked(true); setMode(m); writeLS(MODE_KEY, m) }, [])
  const mode = boardOn && !picked && (storedMode === 'table' || storedMode === 'map') ? 'list' : storedMode
  if (mode === 'table') {
    return (
      <div className={styles.page} data-testid="focus-screener" data-mode="table">
        {modeTabs && <div className={menuStyles.modeBar}>{modeTabs}</div>}
        <div className={styles.tableMode}>
          {/* Screener.jsx hides its own checklist while the Focus layout is on; Table mode keeps it reachable. */}
          <HowToChecklist surface="screener.stocks" />
          {/* ONE bar in Table mode: the List|Table switch leads the table's own toolbar (P14). */}
          <Suspense fallback={<SkeletonTable rows={12} cols={6} />}>
            <ScannerShell toolbarLead={<ModeSwitch mode={mode} onMode={onMode} only={boardOn ? [...BOARD_MODES, mode] : null} />} />
          </Suspense>
        </div>
      </div>
    )
  }
  // Keyed on tablet-or-not: the two boards keep different layouts, so crossing that line (a
  // window dragged narrower, a tablet flag arriving) starts the list page afresh on the right one.
  return <FocusList key={boardTier === 'tablet' ? 'tablet' : 'main'} mode={mode} onMode={onMode} modeTabs={modeTabs} boardTier={boardTier} />
}

// `mode` is 'list' (the list and its chart pane), 'grid' (the same results on the chart grid) or
// 'map' (the same results as a treemap): one screen, one set of rows, three ways to look at them.
function FocusList({ mode, onMode, modeTabs = null, boardTier = null }) {
  // The scan board (SCREENER_SCAN_BOARD_ENABLED, desktop only): `board` is null without it, and
  // then nothing below changes.
  const boardOn = !!boardTier
  const tabletBoard = boardTier === 'tablet'
  const [board, boardApi] = useScanBoard(boardOn, tabletBoard ? 'tablet' : null)
  // Community layouts (SCREENER_LAYOUT_GALLERY_ENABLED): share a layout, use one another member shared.
  // Desktop only: a shared layout is a desktop arrangement, too tight for a tablet.
  const galleryOn = useContext(AuthContext)?.screenerLayoutGalleryEnabled === true && boardTier === 'desktop'
  const isAdmin = useContext(AuthContext)?.user?.role === 'admin'
  const [community, setCommunity] = useState({ open: false, reload: 0 })
  // An admin reviews shared layouts before they are listed: the Layout menu says how many wait.
  // Read when the page opens and again each time the community window closes. Admins only.
  const [reviewCount, setReviewCount] = useState(0)
  const watchReview = galleryOn && isAdmin && !community.open
  useEffect(() => {
    if (!watchReview) return undefined
    let alive = true
    listCommunity().then(out => { if (alive && out.ok) setReviewCount(toReview(out.data.queue)) })
    return () => { alive = false }
  }, [watchReview, community.reload]) // `reload`: the admin just shared one themselves
  const [newsEl, setNewsEl] = useState(null)
  const {
    meta, metaError, retryMeta, s, landed, setRetryNonce, saved, starters, savedError, savedLoaded, refresh, current,
    setCurrent, rsControls, rsRow, rsSteady, result, isLoading, error, count, countLoading, countError, answered, rows,
    total, rowsKey, lastChange, pending, listed, shown, rsRowShown, shownTotal, hasMore, themeData, prices, liveSortOn,
    setLiveSortOn, liveSortEligible, isEdited, newSet, newOnlyOn, listRows, listHasMore, toast, armToast,
    say, holdToast, watch, pageRef, focusList, pickList, sel, radar, filtersOpen, setFiltersOpen, openFilters,
    onListKeyDown, askName, nameDialog, ed, setPref, effectivePinned, togglePin, chooseOption,
    resetControls, chooseScreen, markTouched, myScans, applyScanFilter, undoLast, serverExport, serverExportAs,
    exportCsv, doors, saveAsScreen, saveChanges, rename, frozenList, standingAlert, toNotebook, hasResult, filterCount,
    selected, pool, lists, structures, sortLabel, sortMenu, density, setDensity, showCompany, setShowCompany, rsWaiting,
    drops, listShowing, rsHeadOn, rsAsOf, rsShare, newLine, newLineShows, rsNoteOn, marketLine, rsMarketOn,
    hideMarketLine, alertToggle, rsEmpty, rsEmptyActions, paneProps,
  } = useFocusScreen({ groupRows: !!board?.group && rowsOf(board) !== 'chips' })

  // -- phones (spec 2026-10-16 s3): the chart as a full-screen sheet over the list ----------
  // The CSS hides the side pane at the phone width; a tap there opens the selected stock's chart
  // in PhoneChartSheet. The sheet steps the SAME selection, so the list and the sheet agree.
  const [phoneSheet, setPhoneSheet] = useState(false)
  // pushed: our history entry is (or may still be) on the stack. swallow: pops we caused.
  const sheetHistory = useRef({ pushed: false, swallow: 0 })
  const openPhoneSheet = useCallback(() => {
    setPhoneSheet(true)
    const h = sheetHistory.current
    if (h.pushed) return
    try {
      window.history.pushState({ ...(window.history.state || {}), [SHEET_MARK]: true }, '', window.location.href)
      h.pushed = true
    } catch { /* no history: Back keeps its old meaning */ }
  }, [])
  const closePhoneSheet = useCallback(() => {
    setPhoneSheet(false)
    const h = sheetHistory.current
    // Take our entry back off only while it is still the current one. A spec write while the
    // sheet was open replaces its state; the entry then stays, and the next Back is swallowed.
    if (h.pushed && window.history.state?.[SHEET_MARK]) {
      h.pushed = false
      h.swallow += 1
      window.history.back()
    }
  }, [])
  useEffect(() => {
    // Capture phase, so this runs before the router's and useScreenSpec's own popstate
    // listeners: a Back that only closes the sheet must not re-read the screen (that resets paging).
    const onPop = e => {
      const h = sheetHistory.current
      if (h.swallow > 0) { h.swallow -= 1; e.stopImmediatePropagation(); return }
      if (!h.pushed) return
      h.pushed = false
      e.stopImmediatePropagation()
      setPhoneSheet(false)
    }
    window.addEventListener('popstate', onPop, true)
    return () => window.removeEventListener('popstate', onPop, true)
  }, [])
  const selectRow0 = sel.select
  const onRowSelect = useCallback(i => {
    selectRow0(i)
    if (isPhoneNow()) openPhoneSheet()
  }, [selectRow0, openPhoneSheet])
  // A map tile opens that stock: selected exactly as a row click selects it, then the List.
  const openFromMap = useCallback(t => {
    const i = listRows.findIndex(r => r.ticker === t)
    if (i < 0) return
    s.flush()
    onMode('list')
    onRowSelect(i)
  }, [listRows, s, onMode, onRowSelect])
  // A phone rotated past the phone width (or a window widened) with the sheet open: the sheet
  // closes and the side pane, now shown, carries the same stock.
  useEffect(() => {
    if (!phoneSheet) return undefined
    const mq = window.matchMedia?.(MQ.phone)
    if (!mq) return undefined
    // A `change` only: whether a tap opens the sheet at all is decided once, at the tap.
    const onChange = () => { if (!mq.matches) closePhoneSheet() }
    if (mq.addEventListener) mq.addEventListener('change', onChange); else mq.addListener?.(onChange)
    return () => { if (mq.removeEventListener) mq.removeEventListener('change', onChange); else mq.removeListener?.(onChange) }
  }, [phoneSheet, closePhoneSheet])
  // Next past the last loaded row asks for the next page ONCE, then steps onto its first row.
  const advanceAt = useRef(null)
  const stepPrev = () => { if (sel.index > 0) sel.select(sel.index - 1) }
  const stepNext = () => {
    if (sel.index < listRows.length - 1) { sel.select(sel.index + 1); return }
    if (listHasMore && advanceAt.current !== listRows.length) { advanceAt.current = listRows.length; s.loadMore() }
  }
  useEffect(() => {
    const at = advanceAt.current
    if (at == null) return
    if (!phoneSheet) { advanceAt.current = null; return }
    if (listRows.length > at) { advanceAt.current = null; selectRow0(at) } else if (!listHasMore) advanceAt.current = null
  }, [listRows.length, listHasMore, phoneSheet, selectRow0])

  // ── the joystick hub (phones/tablets), registered over the rows AS SHOWN, like ScannerShell.
  // Its screens door opens the screen menu. Where the hub cannot exist (useHubEligible, the gate
  // its own mount uses) its cursor is ignored entirely: no row props, no sync.
  const screenMenuApi = useRef(null)
  const openScreens = useCallback(() => { screenMenuApi.current?.open() }, [])
  const hubOn = useHubEligible()
  const { resultsRef: hubResultsRef, hubMount, cursor: hubCursor } = useScreenerHubSection({ displayRows: listRows, filters: shown.filters, prices, hasMore: listHasMore, loadMore: s.loadMore, onOpenScans: openScreens, busy: pending })
  const hubIndex = hubCursor.index
  const hubScrubTo = hubCursor.scrubTo
  const selectRow = sel.select
  // Where the hub can exist, the list selection and the hub cursor are kept in step BOTH ways.
  // The cursor has no setIndex; scrubTo(i / (count - 1)) lands exactly on i. A local move (keys,
  // click) or a new screen (reset to row 0) is written into the cursor; a cursor move from the
  // pad is written into the selection. A new screen wins over the cursor's follow-the-ticker.
  const sync = useRef({ sel: sel.index, hub: hubIndex, key: rowsKey })
  useEffect(() => {
    const prev = sync.current
    sync.current = { sel: sel.index, hub: hubIndex, key: rowsKey }
    if (!hubOn || !listRows.length || sel.index === hubIndex) return
    if (prev.key !== rowsKey || prev.sel !== sel.index) {
      const n = listRows.length
      hubScrubTo?.(n > 1 ? sel.index / (n - 1) : 0)
    } else if (prev.hub !== hubIndex && hubIndex >= 0) {
      selectRow(hubIndex)
    }
  }, [hubOn, sel.index, hubIndex, rowsKey, listRows.length, hubScrubTo, selectRow])
  const [sheet, setSheet] = useState(null) // 'howto' | 'methodology' | 'rs-methodology' | 'library' | null
  // RS screens: "How it works" (the first-visit line) and Help's "How the RS screens work" open
  // the Methodology sheet at the RS screens' own page (the server's `rs_screens` document, U6), or
  // at their first column card when the payload carries no such page.
  const openRsHelp = useCallback(() => setSheet('rs-methodology'), [])
  const howToOn = useContext(AuthContext)?.howToChecklistsEnabled === true
  const howTo = howToOn ? approvedChecklist('screener.stocks') : null

  const shortcuts = useShortcutsSheet()
  const saveBoardLayout = async () => {
    const name = await askName({ title: 'Save this layout', label: 'Layout name', initial: '' })
    if (!name) return
    say(boardApi.saveMine(name) ? `Saved the layout "${name.trim()}"` : 'That layout could not be saved')
  }
  const shareBoardLayout = async () => {
    const mine = board.mine.find(m => m.id === board.layoutId)
    const name = await askName({ title: 'Share this layout', label: 'Layout name', initial: mine?.name || '', submitLabel: 'Share', maxLength: MAX_NAME,
      info: 'Shares how your widgets are arranged and the row style, under your display name. Your screens and filters are not shared. It is listed for other members once it has been reviewed.' })
    if (!name) return
    const out = await publishLayout(name, shareable(board))
    if (!out.ok) { say(out.error); return }
    say(`Shared “${name.trim()}”. It is listed once it has been reviewed.`)
    setCommunity(c => ({ ...c, reload: c.reload + 1 }))
  }
  // "Skip to save results": the keyboard door straight to the Save menu.
  const saveSlotRef = useRef(null)
  const skipToSave = e => { e.preventDefault(); saveSlotRef.current?.querySelector('button')?.focus() }

  // With no list to hold them (error, empty), the flagged actions get their own row: there is no
  // list below it to push down. Empty (and hidden) until something is flagged.
  // Back to list: the list takes focus again, on the row the sheet left selected. (The Sheet's own
  // close puts focus back where it was at open first; this runs after it.)
  const sheetWasOpen = useRef(false)
  useEffect(() => {
    if (sheetWasOpen.current && !phoneSheet) focusList()
    sheetWasOpen.current = phoneSheet
  }, [phoneSheet, focusList])
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the list went away under an open sheet; closing it also takes its history entry off
  useEffect(() => { if (phoneSheet && !listShowing) closePhoneSheet() }, [phoneSheet, listShowing, closePhoneSheet])

  const flagsOutsideList = <div className={styles.stateFlags} data-testid="focus-state-flags"><FlaggedActions /></div>
  let body
  if (error) {
    // The list is UNMOUNTED on a scan error: its load-more re-arms when a load
    // settles, so a mounted list would retry a failing page in a loop.
    body = <>{flagsOutsideList}<ErrorState message={scanErrorText(error)} onRetry={() => setRetryNonce(n => n + 1)} /></>
  } else if (!result) {
    body = <div className={styles.body}><div className={styles.listWrap}><ListSkeleton /></div><div className={styles.pane} aria-hidden="true" /></div>
  } else if (total === 0) {
    // The pills are built from the screen that CAME BACK empty, never the live spec: a filter
    // being edited in the drawer must not grow a pill for a screen nobody has run yet.
    body = rsWaiting
      ? <>{flagsOutsideList}<RsEmptyState text={rsWaiting.text} pending={pending} /></>
      : rsEmpty
      ? <>{flagsOutsideList}<RsEmptyState text={rsEmpty.text} actions={rsEmptyActions} pending={pending} /></>
      : <>{flagsOutsideList}<EmptyState filterCount={filterCount} lastChange={lastChange} onUndo={undoLast} onOpenFilters={() => openFilters()}
        pending={pending} spec={answered.shown?.baseSpec || null} meta={meta} coverage={listed?.coverage || null} onRemoveFilter={k => ed.setFilter(k, null)} onRemoveLogic={() => ed.setLogic(null)} /></>
  } else if (mode === 'map') {
    body = (
      <Suspense fallback={<div className={styles.gridView}><ListSkeleton /></div>}>
        <ScreenerHeatMap rows={listRows} themeData={themeData} livePrices={prices} onOpen={openFromMap} />
      </Suspense>
    )
  } else if (mode === 'grid') {
    body = (
      <Suspense fallback={<div className={styles.gridView}><ListSkeleton /></div>}>
        <ScreenerChartGrid rows={listRows} total={newOnlyOn ? listRows.length : shownTotal} hasMore={listHasMore}
          onLoadMore={s.loadMore} resetKey={rowsKey} phone={isPhoneNow()} />
      </Suspense>
    )
  } else if (board) {
    // The scan board: the same list, chart and details, as widgets the member arranges.
    const has = t => hasWidget(board, t)
    const renderWidget = w => {
      if (w.type === 'results') {
        return (
          <ResultList ref={hubResultsRef} itemProps={hubOn ? hubCursor.itemProps : undefined} rows={listRows} index={sel.index} onSelect={onRowSelect} onKeyDown={onListKeyDown}
            livePrices={prices} radar={radar} sortLabel={sortLabel} sortMenu={sortMenu} total={newOnlyOn ? listRows.length : shownTotal} hasMore={listHasMore}
            onLoadMore={s.loadMore} isLoading={isLoading} showCompany={showCompany} pending={pending} structures={structures}
            newSet={newSet} rsRow={rsRowShown} themes={rsRow ? themeData : null} board={{ rows: w.opts?.rows || 'line', logos: board.logos, spark: board.spark, group: board.group, seen: board.seen, hints: board.hints, roomy: board.roomy }} title={current?.name || 'Custom screen'}
            headBelow={rsRow?.list ? (
              <WhyNotHere screenKey={rowsKey} filters={shown.filters} logic={shown.logic} rank={shown.rank}
                filterList={shown.baseSpec?.filters || s.baseSpec.filters} metaFilters={meta?.filters}
                rows={rows} listRows={listRows} hasMore={hasMore} onFound={selectRow} steady={rsSteady} />
            ) : null}
            headExtra={<>{!rsRow && newLine}<FlaggedActions /></>} />
        )
      }
      if (w.type === 'chart') {
        return phoneSheet ? null : (
          <ChartPane {...paneProps} chrome={has('details') ? 'bare' : 'slim'} newsMode={has('news') || has('details') ? 'portal' : 'off'} newsTarget={newsEl} />
        )
      }
      if (w.type === 'details') return <DetailsCard {...paneProps} news={!has('news')} setNewsEl={setNewsEl} />
      if (w.type === 'news') return <section className={boardStyles.widget} aria-label="News and catalysts"><div ref={setNewsEl} className={boardStyles.dNews} /></section>
      if (w.type === 'screens') return <ScreenSidebar starters={starters} saved={saved} pinned={effectivePinned} currentId={current?.id} onApply={chooseScreen} />
      return null
    }
    body = (
      <div className={boardStyles.shell} data-testid="board-shell">
        <Suspense fallback={<ListSkeleton />}>
          <ScanBoard board={board} api={boardApi} renderWidget={renderWidget} onRefused={() => say('Not enough room there. Make another widget smaller first.')} />
        </Suspense>
      </div>
    )
  } else {
    body = (
      <div className={styles.body}>
        <ResultList ref={hubResultsRef} itemProps={hubOn ? hubCursor.itemProps : undefined} rows={listRows} index={sel.index} onSelect={onRowSelect} onKeyDown={onListKeyDown}
          livePrices={prices} radar={radar} sortLabel={sortLabel} sortMenu={sortMenu} total={newOnlyOn ? listRows.length : shownTotal} hasMore={listHasMore}
          onLoadMore={s.loadMore} isLoading={isLoading} showCompany={showCompany} pending={pending} structures={structures}
          newSet={newSet} rsRow={rsRowShown} themes={rsRow ? themeData : null}
          // "Why isn't a stock here?" (unit U8), only on a LIST screen (unit U12, `row.list`: RS exit
          // warnings is not a list a stock qualifies for). It reads the screen the rows on view ANSWER
          // (`shown`), so its rules are the list's own while a new answer is on its way; `hasMore` is
          // the list's, whatever "New only" is hiding.
          headBelow={rsRow?.list ? (
            <WhyNotHere screenKey={rowsKey} filters={shown.filters} logic={shown.logic} rank={shown.rank}
              filterList={shown.baseSpec?.filters || s.baseSpec.filters} metaFilters={meta?.filters}
              rows={rows} listRows={listRows} hasMore={hasMore} onFound={selectRow} steady={rsSteady} />
          ) : null}
          headExtra={<>{!rsRow && newLine}<FlaggedActions /></>} />
        {/* S5: primitives and stable callbacks only, so a tick for another ticker skips the pane.
            ONE chart on a phone: while the sheet shows the chart, the side pane (hidden there by
            CSS) is not mounted, so no second StockChart fetches bars behind it. */}
        {!phoneSheet && <ChartPane {...paneProps} />}
      </div>
    )
  }

  // ⭐ W2-C1: what UCT Agent may read here and the door it opens a saved screen through (applyScreen — the Screen menu's own)
  // (`quickChoices`, unit U11: this layout lays a choice named with the open over the screen, applyScreen above)
  useScreenerAgentHost({ rows, total, current, edited: isEdited, filters: Object.keys(s.filters || {}), loading: isLoading, saved, starters, applyScreen: chooseScreen, quickChoices: true, refresh })
  return (
    // `data-phone-scroll` (RS screens): on a phone the whole page scrolls, not the list alone
    // (FocusScreener.module.css). Seen on the live site on 2026-11-15 at 390 x 778: the RS
    // controls, the ratings line, the market line and the "not in this list" line left the list
    // a 152px window, about one stock, with the floating buttons over it.
    <div ref={pageRef} className={styles.page} data-testid="focus-screener" data-mode="list" data-density={density} data-board={board ? '' : undefined} onKeyDown={shortcuts.onKeyDown}
      data-phone-scroll={rsRow && mode !== 'map' && mode !== 'grid' ? '' : undefined}
      onKeyDownCapture={markTouched} onPointerDownCapture={markTouched} onWheelCapture={markTouched} onScrollCapture={markTouched}>
      {/* The page's one h1, for assistive tech; the top bar carries the visible title. */}
      <h1 className="sr-only">Screener</h1>
      <SkipLinkPortal>
        <SkipLink href="#focus-results" className={styles.skipLink} target={() => pageRef.current?.querySelector('[data-focus-list]')}>Skip to results</SkipLink>
        <a href="#focus-save" className={styles.skipLink} onClick={skipToSave}>Skip to save results</a>
      </SkipLinkPortal>
      <FocusTopBar
        modesOnly={board ? [...new Set([...BOARD_MODES, mode])] : null}
        layoutMenu={board && mode === 'list' ? <BoardMenu board={board} api={boardApi} onSaveAs={saveBoardLayout} onCommunity={galleryOn ? () => setCommunity(c => ({ ...c, open: true })) : null} onShare={galleryOn ? shareBoardLayout : null} reviewCount={reviewCount} /> : null}
        optionsTab={modeTabs}
        screenMenu={<>
          {board && board.screens === 'tabs' && !tabletBoard && landed && (
            <ScreenTabs starters={starters} saved={saved} pinned={effectivePinned} currentId={current?.id} currentName={current?.name || 'Custom screen'}
              isEdited={isEdited} count={pending ? null : shownTotal} onApply={chooseScreen} />
          )}
          <ScreenMenu apiRef={screenMenuApi} landing={!landed} pool={pool} currentName={current?.name} currentId={current?.id} isEdited={isEdited} count={pending ? null : shownTotal} countPending={pending && !error}
            starters={starters} saved={saved} pinned={effectivePinned} onTogglePin={togglePin} onApply={chooseScreen}
            onSaveChanges={current?.kind === 'saved' && isEdited ? saveChanges : null}
            onSaveAsNew={savedLoaded && !savedError ? saveAsScreen : null}
            onRename={current?.kind === 'saved' ? rename : null}
            onNewScreen={() => { ed.clearFilters(); ed.setLogic(null); setCurrent(null); openFilters() }}
            myScans={myScans} onUseScan={applyScanFilter} meta={meta}
            triggerLabel={board && board.screens === 'tabs' && !tabletBoard && landed ? 'All screens' : null} />
        </>}
        filterCount={filterCount} onOpenFilters={() => openFilters()}
        dataReceipt={<DataReceipt snapshotDate={listed?.snapshot_date} live={listed?.snapshot?.live} premarket={listed?.snapshot?.premarket} coverage={listed?.coverage} />}
        mode={mode} onMode={m => { s.flush(); onMode(m) }}
        saveMenu={(
          <span ref={saveSlotRef} id="focus-save" className={styles.saveSlot}>
            <SaveMenu canSaveScreen={savedLoaded && !savedError} canFrozenList={doors.promote && hasResult && !pending && total > 0}
              canAlert={doors.alert} canNotebook={hasResult && !pending} count={pending ? null : shownTotal} hasResult={hasResult}
              onSaveScreen={saveAsScreen} onFrozenList={frozenList} onAlert={standingAlert} onNotebook={toNotebook} />
          </span>
        )}
        moreMenu={<MoreMenu onExportCsv={exportCsv} onExportXlsx={serverExport ? () => serverExportAs('xlsx') : null}
          liveSortEligible={liveSortEligible} liveSortOn={liveSortOn} onToggleLiveSort={() => setLiveSortOn(v => !v)}
          density={density} onDensity={d => { setDensity(d); writeLS(DENSITY_KEY, d) }}
          showCompany={showCompany} onToggleCompany={() => setShowCompany(v => { writeLS(COMPANY_KEY, v ? '0' : '1'); return !v })}
          /* Owner ruling 2026-11-17: no Table and no heat map as views on the board. The older page
             stays reachable for what only it has (the full scan builder), under that name. */
          views={board ? [['Scan builder', () => { s.flush(); onMode('table') }]] : null} />}
        helpMenu={<HelpMenu onHowTo={howTo ? () => setSheet('howto') : null} onMethodology={() => setSheet('methodology')}
          onLibrary={() => setSheet('library')} onGlossary={() => openFilters()} shortcuts={shortcuts}
          onRsHelp={starters.some(x => x && x.row) ? openRsHelp : null} />}
      />
      {/* The context line: the open screen's quick controls (a starter that declares them), then
          its facts at the far end. One line; nothing is drawn for a screen with neither. */}
      {(rsControls.length > 0 || rsHeadOn) && (
        <div className={styles.subBar} data-testid="focus-context">
          {rsControls.length > 0 && <QuickControls controls={rsControls} filters={s.filters} sort={s.sort} rank={s.rank} onChoose={chooseOption} onReset={resetControls} />}
          {rsHeadOn && <RsHeaderLine newLine={newLine} showNewLine={newLineShows} asOf={rsAsOf} share={rsShare} pending={pending} alerts={alertToggle} />}
        </div>
      )}
      {/* The notices line: everything the page has to say, on one quiet line (never a stack of
          banners over the list). Nothing is drawn when there is nothing to say. */}
      {(rsMarketOn || rsNoteOn || (metaError && !meta) || drops.length > 0) && (
        <div className={styles.notices} data-testid="focus-notices">
          {rsMarketOn && <RsMarketLine text={marketLine.text} state={marketLine.state} onHide={hideMarketLine} />}
          {rsNoteOn && <RsFirstVisit onHow={openRsHelp} onDismiss={() => setPref('screener_rs_note_seen', '1')} />}
          {metaError && !meta && (
            // The list still renders with the current screen; only the filter registry is missing.
            <div className={styles.metaNote} role="alert">
              <span>Filters couldn&apos;t be loaded, so the drawer is empty for now.</span>
              <button type="button" className={styles.btn} onClick={retryMeta}>Retry</button>
            </div>
          )}
          {drops.length > 0 && <p className={styles.dropNote} role="status">{drops.join(' ')}</p>}
        </div>
      )}
      {board && board.edit && mode === 'list' && <BoardEditBar board={board} api={boardApi} />}
      {body}
      <PhoneChartSheet open={phoneSheet && listShowing} onClose={closePhoneSheet} row={selected}
        onPrev={stepPrev} onNext={stepNext} canPrev={sel.index > 0} canNext={sel.index < listRows.length - 1 || listHasMore}>
        <ChartPane {...paneProps} phone />
      </PhoneChartSheet>
      <FiltersDrawer open={filtersOpen} onClose={() => setFiltersOpen(false)} meta={meta} filters={s.filters} logic={s.logic}
        onSetFilter={ed.setFilter} onClear={() => { ed.clearFilters(); ed.setLogic(null) }} onSetLogic={ed.setLogic}
        count={capToTopN(count, s.baseSpec)} countLoading={countLoading} countError={countError} lists={lists} />
      <Sheet open={sheet === 'howto'} onClose={() => setSheet(null)} variant="auto" title={howTo?.title || 'How to use this screen'}
        ariaLabel="How to use this screen" maxWidth={560}>
        {sheet === 'howto' && howTo && <ol className={styles.howToSteps}>{howTo.steps.map((t, i) => <li key={i}>{t}</li>)}</ol>}
      </Sheet>
      <Sheet open={sheet === 'methodology' || sheet === 'rs-methodology'} onClose={() => setSheet(null)} variant="auto" title="Methodology" ariaLabel="Methodology" maxWidth={880}>
        {sheet === 'methodology' && <MethodologyPanel />}
        {sheet === 'rs-methodology' && <MethodologyPanel focusSection="rs_screens" focusColumns={RS_SCREENS_COLUMNS} />}
      </Sheet>
      <Sheet open={sheet === 'library'} onClose={() => setSheet(null)} variant="auto" title="Structure library" ariaLabel="Structure library" maxWidth={880}>
        {sheet === 'library' && <StructureProvenance />}
      </Sheet>
      {hubMount}
      {galleryOn && board && community.open && (
        <Suspense fallback={null}>
          <CommunityLayouts board={board} api={boardApi} isAdmin={isAdmin} reloadKey={community.reload} say={say}
            onShare={shareBoardLayout} onClose={() => setCommunity(c => ({ ...c, open: false }))} />
        </Suspense>
      )}
      {nameDialog}
      {shortcuts.sheet}
      {toast && (
        <div className={styles.toast} role="status" aria-live="polite" data-testid="focus-toast"
          onMouseEnter={holdToast} onMouseLeave={armToast} onFocus={holdToast} onBlur={armToast}>
          <span>{toast.msg}</span>
          {toast.changeList && watch.lists.length > 1 && (
            <Menu label="Change list" trigger="Change list" triggerClassName={styles.toastBtn} align="right" width={220}>
              <MenuHeading>W adds to</MenuHeading>
              {watch.lists.map(l => (
                <MenuItem key={l.id} onSelect={() => pickList(l)} hint={String(l.id) === String(watch.target?.id) ? 'now' : undefined}>{l.name}</MenuItem>
              ))}
            </Menu>
          )}
        </div>
      )}
    </div>
  )
}