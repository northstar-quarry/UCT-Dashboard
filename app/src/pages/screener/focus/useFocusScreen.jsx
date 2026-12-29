// One open screen: its filters and sort, the rows it lists, the selected stock, New today, the RS
// screens' extras, saving, exporting and the row actions. Everything the Screener knows about a
// screen that is not where things sit on the page. FocusScreener lays it out as the page; a Results
// widget (workspace/) lays the same thing out inside a widget. The two differ only in their `home`:
// where the open screen is kept, and what else on the page may be asked along with it.
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AuthContext } from '../../../context/AuthContext'
import useScreenerMeta from '../hooks/useScreenerMeta'
import useScreenerScan from '../hooks/useScreenerScan'
import { LIVE_REFRESH_MS } from '../hooks/liveRefresh'
import useScreenerCount from '../hooks/useScreenerCount'
import useSavedScreens from '../hooks/useSavedScreens'
import { REQUIRED_COLS } from '../shell/useScreenSpec'
import { LIVE_WINDOW } from '../shell/VirtualResults'
import { LIVE_SORTABLE, sortRowsLive } from '../shell/liveSort'
import { fetchAllRows } from '../exportCsv'
import { exportScreen } from '../shell/csvExport'
import { buildScreenerCapture } from '../shell/notebookCapture'
import { DEFAULT_SORT } from '../shell/specUrl'
import { joinedScanReceipts } from '../ScanFilterChip'
import { nextSort } from '../../../lib/presentation/dataGrid/gridSort'
import { exportQuota, downloadExport } from '../../../lib/dataExport'
import { fileColumns, fileHeads, fileNameOf } from './listFile'
import { marketDay } from './dates'
import useRealtimePrices from '../../../hooks/useRealtimePrices'
import useWatchlistThemes from '../../../hooks/useWatchlistThemes'
import usePreferences, { parsePref } from '../../../hooks/usePreferences'
import { useFlagged } from '../../../hooks/useFlagged'
import { prefetchBars } from '../../../utils/barsWarm'
import { chartsLinkPath } from '../../../lib/chartDeepLink'
import Down from './Down'
import Menu, { MenuItem, MenuHeading } from './Menu'
import { coverageHasDrop } from './DataReceipt'
import NewTodayLine from './NewTodayLine'
import useNewToday from './useNewToday'
import { activeStructures, structureLabels, structureDescs, setupLine } from './setupLine'
import { plainColumnLabel } from './plainWords'
import { firstWay, sortableColumns } from './sortKeys'
import { capToTopN, poolOf } from './counts'
import { defaultLanding, sameScreen, readLandingSeed, writeLandingSeed, readLastScreen, writeLastScreen, rsExtras } from './landing'
import { livePriceOf } from './livePrice'
import { PAGE_HOME, POOL_KEYS, normalSpec, readNamed, rememberNamed } from './screenHome'
import useFocusSelection from './useFocusSelection'
import useWatchlistTarget from './useWatchlistTarget'
import { namingOf, whyItsHere, whyColumns } from './whyItsHere'
import { bareName } from './bareDef'
import { rowFact, factColumns } from './rowFact'
import { cleanColumns, columnsForScreen } from './tableColumns'
import { describeEmptying } from './emptyUndo'
import usePinnedScreens from './usePinnedScreens'
import { RS_CONTROLS_PREF, RS_NOTE_PREF, RS_LEADERS_ID, controlsOf, applyOption, specWithChoices, choicesFor, withChoice, withoutChoices, controlStarterFor, placeOverride, offeredChoices, sortOf, sortLabelOf, rankLabelOf, rankedBy, steadyOf } from './rsScreens'
import { rowConfigOf, rowColumns, ratingsAsOf, sectorShare, rowFacts, setupWords } from './rsRows'
import { marketLineOf, readMarketHidden, writeMarketHidden } from './rsMarket'
import RsAlertToggle from './RsAlertToggle'
import { rsAlertsOf } from './rsAlerts'
import { droppedReasons } from './droppedReasons'
import { useNameDialog } from './useNameDialog'
import { ZERO_MATCH_NOTE } from './NameDialog'
import {
  useRadar, useSaveDoors, poolOptions, createScreen, updateScreen,
  saveFrozenList, saveStandingAlert, saveToNotebook,
} from './focusActions'
import { countFilters, joinScans, ownOf } from './ownRules'
import { GROUP_FIELDS, inGroups } from './itsGroup'
import styles from './FocusScreener.module.css'

// Every column the list, the chart header and the setup line read. Each must be a
// real snapshot column: the scan refuses an unknown one with a 400. `bars_asof` (in
// snapshot_db.COLUMNS) lets the why strip name each row's own close.
export const LIST_COLUMNS = ['base_render', 'base_pivot_px', 'vol_ratio', 'rvol_live', 'rs_rank', 'market_cap', 'adr_pct', 'industry', 'sector', 'next_earnings_date', 'bars_asof']
export const DENSITY_KEY = 'uct.screener.density'
export const COMPANY_KEY = 'uct.screener.showCompany'
const TOAST_MS = 4500
// How long a bare first open waits for the saved screens and the member's preferences before
// landing with whatever has answered (the whole universe if neither has).
// (A last-used screen does not wait for anything; the wait only bounds a first-timer's reads.)
const LANDING_WAIT_MS = 3000
// A list on a board says "Loading screen…" for longer: nothing is listed yet, so a slow answer moves nothing, and every
// stock in between is a wrong list for a second or two and a scan of the whole market while the server is slow.
const BOARD_WAIT_MS = 12000
export const readLS = (k, d) => { try { return localStorage.getItem(k) ?? d } catch { return d } }
export const writeLS = (k, v) => { try { localStorage.setItem(k, v) } catch { /* private mode */ } }
const fmtN = v => Number(v || 0).toLocaleString('en-US')

// What the list is an answer to: criteria, pool and sort (not columns or page).
const screenSigOf = sp => JSON.stringify({ f: sp?.filters || [], l: sp?.logic || null, r: sp?.rank || null, sort: sp?.sort || null })

// `groupRows`: each setup's stocks together (the board's "Group by setup").
// `warm`: this list drives a chart, so its stocks' bars are fetched ahead of the member.
// `onMove`: told the row a click or a key moved to (useFocusSelection).
// `only`: the part of the list on show, [{ text, filters }], applied after its ranking and top N. A way of looking, never
// part of the screen: saving, alerts and New today go on being about the whole of it. The same array until it changes.
// `alsoRead`: fields the widgets beside the list read off its rows, one string. The server leaves out one it does not have.
export default function useFocusScreen({ groupRows = false, home = PAGE_HOME, warm = true, onMove, table = false, tableCols = null, tableSetup = false, only = null, alsoRead = '' } = {}) {
  const navigate = useNavigate()
  const { meta, error: metaError, retry: retryMeta } = useScreenerMeta()
  const viewColumnsFor = useMemo(() => {
    const map = Object.fromEntries((meta?.views || []).map(v => [v.key, v.columns]))
    return key => map[key] || map.overview || null
  }, [meta])
  const s = home.useSpec({ viewColumnsFor })

  // A bare first open (no spec or door in the URL) lands on the first pinned screen. Until that
  // decision is made the scan and the count are held, so the page asks for the landing screen
  // once instead of the whole universe first and the pinned screen second. A URL that carried
  // a spec or a door decides at mount: nothing is held.
  const arrivedBare = useRef(null)
  if (arrivedBare.current === null) arrivedBare.current = home.isBare()
  const [landed, setLanded] = useState(() => !arrivedBare.current)

  // ── the scan ─────────────────────────────────────────────────────────────
  // Retry must change the spec's JSON or useScreenerScan refires nothing (ScannerShell's recipe).
  const [retryNonce, setRetryNonce] = useState(0)
  // ── screen identity (which starter or saved screen is applied). Read BEFORE the scan is built:
  // the columns the list asks for depend on the open starter (RS screens, below).
  const { saved, starters, rsMarket, rsPending, rsAlerts, setRsAlert, error: savedError, loaded: savedLoaded, refresh } = useSavedScreens()
  const [current, setCurrent] = useState(() => (arrivedBare.current ? null : home.screen(s.baseSpec)))
  // ── RS screens (unit U5): what the open screen's STARTER adds to it ──────
  // The starter on view, from the live starters payload by id; it may carry `controls`, `row`
  // and `empty` (CONTRACT-SCREENS.md). A saved screen, a custom screen and a starter without them
  // get nothing: nothing below draws and nothing more is asked of the server.
  // Until the payload has answered, a screen that landed from this browser's memory reads what
  // that memory kept of it (landing.js rsExtras), so its first scan already asks for its row's
  // columns: one scan on a bare open, never a plain list first and the RS list a moment later.
  const rsStarter = useMemo(() => {
    if (!current || current.kind === 'saved') return null
    const live = starters.find(x => String(x.id) === String(current.id))
    if (live) return live
    if (savedLoaded && !savedError) return null
    return current.controls || current.row || current.empty ? current : null
  }, [current, starters, savedLoaded, savedError])
  const rsControls = useMemo(() => controlsOf(rsStarter), [rsStarter])
  // The place column follows the chosen option when it names one (unit U6: the period boards of
  // Top RS Rating are numbered by their own place, never by the overall one). A column name or
  // null, read from the working spec, so the memo below moves only when the column does.
  const rsPlace = placeOverride(rsControls, { filters: s.filters, sort: s.sort, rank: s.rank })
  const rsRow = useMemo(() => rowConfigOf(rsStarter, rsPlace), [rsStarter, rsPlace])
  // How the open starter keeps its own list, when it does (unit U12: UCT RS Leaders), for
  // "Why isn't a stock here?".
  const rsSteady = useMemo(() => steadyOf(rsStarter), [rsStarter])
  // ⛔ Asked ONLY for a starter that carries `row`: the scan refuses a column the server does not
  // have with a 400, and these exist only where the RS screens do. Keyed on the names, so the
  // live payload replacing a remembered copy of the same starter asks nothing again.
  const rsCols = rowColumns(rsRow).join(',')
  // A Results widget drawn as a table asks for its columns too (tableColumns.js says whose they are).
  const tableOwn = useMemo(() => (table ? cleanColumns(s.columns) || cleanColumns(tableCols) : null), [table, s.columns, tableCols])
  const tableKeys = useMemo(() => (table ? tableOwn || columnsForScreen(s.baseSpec, meta) : null), [table, tableOwn, s.baseSpec, meta])
  const askGroups = inGroups(sortOf(s))
  const columns = useMemo(() => [...new Set([...REQUIRED_COLS, ...LIST_COLUMNS, ...whyColumns(s.filters, s.rank), ...factColumns(rowFact(s.filters)), ...(askGroups ? [...GROUP_FIELDS, askGroups] : []), ...(rsCols ? rsCols.split(',') : []), ...(tableKeys || [])])], [s.filters, s.rank, askGroups, rsCols, tableKeys])
  const part = useMemo(() => (only?.length ? only.flatMap(p => p.filters) : null), [only])
  const partKey = part ? JSON.stringify(part) : ''
  // Rows already loaded do not hold a column asked for now, so the list is read again from its first page. So it is
  // when another part of it is on show.
  const columnsKey = `${columns.join(',')}${partKey}${alsoRead}`
  const [loadedFor, setLoadedFor] = useState(columnsKey)
  if (loadedFor !== columnsKey) { setLoadedFor(columnsKey); if (s.page > 1) s.resetPage() }
  // The screen's identity for the selection: a new screen starts at row 0; paging,
  // a live re-sort or a retry of the same screen keep the selected stock.
  const screenSig = `${screenSigOf(s.baseSpec)}${partKey}`
  // Every spec handed to the scan remembers the screen it was built from, so an answer
  // is filed under the screen that ASKED for it, never under whatever is on screen when it
  // lands (an answer for A arriving after the member moved to B is A's, not B's).
  const askedBy = useRef(new WeakMap())
  const scanSpec = useMemo(() => {
    // `columns` always goes last: the hook keys on this object's JSON, and useScreenSpec only
    // puts `columns` in its spec once the filter registry has answered, so a registry answering
    // after the landing scan otherwise reorders the JSON and asks the same screen again.
    const { columns: _registryColumns, ...base } = s.scanSpec
    const sp = { ...base, ...(part ? { only: part } : {}), ...(alsoRead ? { also: alsoRead.split(',') } : {}), columns, ...(retryNonce ? { _retry: retryNonce } : {}) }
    askedBy.current.set(sp, { sig: screenSig, filters: s.filters, logic: s.logic, rank: s.rank, baseSpec: s.baseSpec, part })
    return sp
  }, [s.scanSpec, part, alsoRead, columns, retryNonce, screenSig, s.filters, s.logic, s.rank, s.baseSpec])
  const { result, answeredSpec, isLoading, error } = useScreenerScan(landed ? scanSpec : null, { leading: true, refreshMs: LIVE_REFRESH_MS, ask: home.ask, together: home.together })
  // A widget's list says its own count, so a separate one is asked only while its filters are open.
  const [filtersOpen, setFiltersOpen] = useState(false)
  const { count, isLoading: countLoading, error: countError } = useScreenerCount(landed && (!home.keep || filtersOpen) ? s.baseSpec : null)

  // Each new scan answer is folded in ONCE, during render (React's "adjust state when an
  // input changes" pattern), so the rows, the selection's reset key and the empty-state
  // bookkeeping all move in the same render as the answer. Everything is read from the
  // screen the answer was asked for (`asked`), never from the screen shown now:
  //  · rows accumulate across pages, as in ScannerShell; a later page skips any ticker
  //    already loaded, and a later page for a screen other than the one listed is dropped;
  //  · the reset key moves only on a page-1 answer, to the screen it answered, so a new
  //    screen starts at row 0 while paging, a live re-sort or a retry keep the stock;
  //  · `prev` is the last screen that had rows, for "your last change took it to 0", and
  //    the undo it offers survives further changes while the list stays at 0;
  //  · a later page that comes back EMPTY ends paging (`exhausted`), whatever `total`
  //    says, so the list's load-more re-arm cannot ask for the same empty page forever.
  // `listed`: the page-1 answer of the screen on view. The coverage note, the data receipt and the
  // scan receipts read it, never the hook's latest answer (which may be a dropped one).
  const [answered, setAnswered] = useState({ result: null, listed: null, rows: [], total: null, rowsKey: '', exhausted: false,
    shown: null, prev: { filters: null, baseSpec: null, total: null }, lastChange: null, dropped: {} })
  // A page-1 answer for the screen now set, folded in as the list.
  const foldPage1 = (base, res, asked) => {
    let { prev, lastChange: change } = base
    const defs = Object.fromEntries((meta?.filters || []).map(f => [f.key, f]))
    // Part of a list says nothing about what the screen finds.
    const desc = asked.part ? null : describeEmptying({ prevSpec: { filters: prev.filters }, prevTotal: prev.total,
      nextSpec: { filters: asked.filters }, nextTotal: res.total, defs })
    // A 0→0 step keeps the offer: the undo still goes back to the last screen with rows.
    change = desc ? { ...desc, undo: prev } : (res.total === 0 && base.total === 0 ? change : null)
    // the "took the list from N to 0" number is the count the member saw (S2: capped at top_n)
    if (res.total > 0 && !asked.part) prev = { filters: asked.filters, baseSpec: asked.baseSpec, total: capToTopN(res.total, asked) }
    const { [asked.sig]: _used, ...dropped } = base.dropped
    return {
      ...base, result: res, listed: res, total: res.total, prev, lastChange: change, rows: res.rows || [], rowsKey: asked.sig,
      exhausted: false, shown: { filters: asked.filters, logic: asked.logic, rank: asked.rank, baseSpec: asked.baseSpec }, dropped,
    }
  }
  if (result && result !== answered.result) {
    // A spec this mount did not build is never filed under the screen on view: dropped.
    const asked = (answeredSpec && askedBy.current.get(answeredSpec)) || null
    const page1 = result.page === 1
    if (!asked) {
      setAnswered({ ...answered, result })
    } else if (page1 && asked.sig !== screenSig && asked.sig !== answered.rowsKey) {
      // A superseded intermediate screen: never shown and never the undo target. Its answer is
      // kept aside (the last few, one per screen) in case the member returns to that screen
      // before anything newer is asked: the scan does not ask again for a spec it already sent.
      const kept = Object.entries(answered.dropped).filter(([k]) => k !== asked.sig).slice(-4)
      setAnswered({ ...answered, result, dropped: Object.fromEntries([...kept, [asked.sig, { result, asked }]]) })
    } else if (page1) {
      setAnswered(foldPage1(answered, result, asked))
    } else if (asked.sig !== answered.rowsKey) {
      setAnswered({ ...answered, result }) // a later page counts only for the screen listed
    } else {
      const have = new Set(answered.rows.map(r => r.ticker))
      const fresh = (result.rows || []).filter(r => !have.has(r.ticker) && have.add(r.ticker))
      setAnswered({ ...answered, result, rows: [...answered.rows, ...fresh], exhausted: !fresh.length })
    }
  } else if (answered.rowsKey !== screenSig && answered.dropped[screenSig]) {
    // Back on a screen whose answer arrived while it was not current: adopt it now.
    const d = answered.dropped[screenSig]
    setAnswered({ ...foldPage1(answered, d.result, d.asked), result: answered.result })
  }
  const { rows, total, rowsKey, lastChange, exhausted } = answered
  // On a scan error nothing is listed, so nothing is described either.
  // The listed rows answer an earlier screen than the one now set: the new screen's answer
  // is still on its way, so the list is shown dimmed and cannot be clicked.
  const pending = !!result && rowsKey !== screenSig
  const listed = error ? null : answered.listed
  const shown = answered.shown || { filters: s.filters, logic: s.logic, rank: s.rank }
  // RS screens: the rows on view answer `shown`, which is the screen before this one while a new
  // answer is on its way. Their place numeral is read by the option THAT screen had chosen, so a
  // board being left is never renumbered by the column of the board being opened.
  const rsPlaceShown = placeOverride(rsControls, { filters: shown.filters, sort: shown.baseSpec?.sort || s.sort, rank: shown.rank })
  const rsRowShown = useMemo(() => rowConfigOf(rsStarter, rsPlaceShown), [rsStarter, rsPlaceShown])
  // Rows in the order of the groups they belong to stand under their names (ResultList.jsx, itsGroup.js).
  const byGroup = inGroups(sortOf({ sort: shown.baseSpec?.sort, rank: shown.rank }))
  // S2: a ranked screen lists at most its top_n; every count shown for the list says so.
  const shownTotal = capToTopN(total, shown)
  const hasMore = shownTotal != null && rows.length < shownTotal && !exhausted && !pending
  // Row actions (Enter, W, Shift+F, the hub's actions) do nothing while the rows are the
  // previous screen's; arrow keys may still move the highlight.
  const pendingRef = useRef(pending)
  pendingRef.current = pending

  const liveTickers = useMemo(() => rows.slice(0, LIVE_WINDOW).map(r => r.ticker), [rows])
  // Each loaded stock's primary theme, in ONE batched read per list (cached 30 min), never one
  // per step: the pane names the selected stock's theme beside its setup.
  const themeTickers = useMemo(() => rows.map(r => r.ticker), [rows])
  const { themeData } = useWatchlistThemes(themeTickers)
  const { prices = {} } = useRealtimePrices(liveTickers) || {}
  useEffect(() => { if (warm && rows.length) prefetchBars(rows.slice(0, 30).map(r => r.ticker), 'D') }, [rows, warm])
  const [liveSortOn, setLiveSortOn] = useState(false)
  const liveSortEligible = LIVE_SORTABLE.has(sortOf(s)?.key)
  const displayRows = useMemo(() => (liveSortOn && liveSortEligible ? sortRowsLive(rows, s.sort, prices) : rows),
    [liveSortOn, liveSortEligible, rows, s.sort, prices])

  // ── New today (spec 2026-10-16 s1) ───────────────────────────────────────
  // Asked with the screen's criteria only (the filter LIST, logic, rank), so a re-sort asks
  // nothing. Off (the payload flag) asks nothing and draws nothing.
  const specKey = normalSpec(s.baseSpec)
  const isEdited = !!current && normalSpec(current.spec) !== specKey
  const ntOn = useContext(AuthContext)?.screenerNewTodayEnabled === true
  // ⭐ ASKED BY THE SCREEN'S IDENTITY, NOT BY ITS RECONSTRUCTED FILTERS. The nightly record is
  // keyed on the starter's or saved screen's OWN spec; the editor's filter list can differ from
  // it in order and in the member's carried pool (applySpec keeps Global/UCT/Watchlist). So an
  // unedited named screen asks with `current.spec`. A member's pool carried onto a screen that
  // does not name one is a different population from the All Market record, so it asks
  // nothing rather than marking names against the wrong set; an edited screen was never
  // recorded and asks with its own criteria (the server answers `unsaved`).
  const ntIdentity = !isEdited && current?.spec ? current.spec : null
  const carriedPool = !!ntIdentity && !(ntIdentity.filters || []).some(f => POOL_KEYS.includes(f?.key))
    && (s.baseSpec.filters || []).some(f => POOL_KEYS.includes(f?.key))
  const ntFilters = ntIdentity ? ntIdentity.filters : s.baseSpec.filters
  const ntLogic = ntIdentity ? (ntIdentity.logic || null) : s.logic
  const ntRank = ntIdentity ? (ntIdentity.rank || null) : s.rank
  const ntCriteria = useMemo(() => ({ filters: ntFilters, logic: ntLogic, rank: ntRank }), [ntFilters, ntLogic, ntRank])
  const nt = useNewToday(ntCriteria, ntOn && !carriedPool)
  const newSet = useMemo(() => (nt?.state === 'ok' ? new Set(nt.entered || []) : null), [nt])
  const [newOnly, setNewOnly] = useState(false)
  // A different screen starts with every row shown. Keyed on the criteria (what the answer is
  // about), so a re-sort of the same screen keeps New only on.
  const ntKey = JSON.stringify(ntCriteria)
  useEffect(() => { setNewOnly(false) }, [ntKey])
  const newOnlyOn = newOnly && !!newSet
  // ⛔ ONE list: the rows shown, the selection, the hub cursor and the count all read
  // `listRows`, so the arrow keys step through exactly what is on screen.
  const listRowsBase = useMemo(() => (newOnlyOn ? displayRows.filter(r => newSet.has(r.ticker)) : displayRows), [newOnlyOn, displayRows, newSet])
  // `groupRows` (the board's "Group by setup"): the same rows, each setup's stocks together (groups in the order
  // their first stock ranks). Off, and without the board, the list is untouched.
  const listRows = useMemo(() => {
    if (!groupRows || byGroup) return listRowsBase
    const keyOf = r => (rsRowShown ? setupWords(r) : setupLine(r, {}).text) || 'Other'
    const order = []
    const by = new Map()
    listRowsBase.forEach(r => { const k = keyOf(r); if (!by.has(k)) { by.set(k, []); order.push(k) } by.get(k).push(r) })
    return order.flatMap(k => by.get(k))
  }, [groupRows, byGroup, listRowsBase, rsRowShown])
  // New only filters the LOADED rows; paging is held while it is on, or the list's load-more
  // would page through the whole screen looking for rows the filter hides.
  const listHasMore = hasMore && !newOnlyOn

  // ── toast ────────────────────────────────────────────────────────────────
  const [toast, setToast] = useState(null) // {msg, changeList}
  const toastTimer = useRef(null)
  const armToast = useCallback(() => {
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(null), TOAST_MS)
  }, [])
  const say = useCallback((msg, opts = {}) => { if (!msg) return; setToast({ msg, ...opts }); armToast() }, [armToast])
  useEffect(() => () => clearTimeout(toastTimer.current), [])
  const holdToast = () => clearTimeout(toastTimer.current)

  // ── row actions ──────────────────────────────────────────────────────────
  const { toggle: toggleFlag, isFlagged } = useFlagged()
  const watch = useWatchlistTarget()
  const watchAdd = watch.add
  const watchRow = useCallback(async row => {
    const out = await watchAdd(row.ticker)
    say(out.message, { changeList: true })
  }, [watchAdd, say])
  const onWatch = useCallback(row => { if (!pendingRef.current) watchRow(row) }, [watchRow])
  const onFlag = useCallback(row => { if (!pendingRef.current) toggleFlag(row.ticker) }, [toggleFlag])
  // Write any pending URL change first, so Back from the full chart returns to this screen.
  const flushSpec = s.flush
  const onOpen = useCallback(row => { if (pendingRef.current) return; flushSpec(); navigate(chartsLinkPath({ symbol: row.ticker, tf: 'D' })) }, [flushSpec, navigate])
  const pageRef = useRef(null)
  const focusList = useCallback(() => { pageRef.current?.querySelector('[data-focus-list]')?.focus() }, [])
  // After choosing a list, focus goes back to the results so the next W adds there.
  const pickList = l => {
    watch.setTarget(l.id)
    say(`W now adds to ${l.name}`, { changeList: true })
    focusList()
  }
  // B7: the pane's Flag and Add to watchlist hand focus back to the results, so ↓ keeps stepping.
  // While pending the click does nothing, so focus stays on the (dimmed) button.
  const paneFlag = useCallback(row => { if (pendingRef.current) return; onFlag(row); focusList() }, [onFlag, focusList])
  const paneWatch = useCallback(row => { if (pendingRef.current) return; onWatch(row); focusList() }, [onWatch, focusList])

  const sel = useFocusSelection({ rows: listRows, resetKey: rowsKey, hasMore: listHasMore, onLoadMore: s.loadMore, onOpen, onFlag, onWatch, warm, onMove })

  const radar = useRadar(displayRows)

  // ── drawer and sheets ────────────────────────────────────────────────────
  const focusSearchNext = useRef(false)
  const openFilters = useCallback((focusSearch = false) => { focusSearchNext.current = focusSearch; setFiltersOpen(true) }, [])
  // The drawer focuses its first control in its own effect; a parent effect runs
  // after a child's, so "/" can move focus on to "Find a filter" here.
  useEffect(() => {
    if (!filtersOpen || !focusSearchNext.current) return
    focusSearchNext.current = false
    document.querySelector('[role="dialog"][aria-label="Filters"] input[aria-label="Find a filter"]')?.focus()
  }, [filtersOpen])
  const selKeyDown = sel.onKeyDown
  const onListKeyDown = useCallback(e => {
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing) { e.preventDefault(); openFilters(true); return }
    selKeyDown(e)
  }, [selKeyDown, openFilters])
  // B7: ↑/↓ pressed anywhere in the chart pane step the list, and the list takes focus back.
  const paneNavKey = useCallback(e => { selKeyDown(e); focusList() }, [selKeyDown, focusList])
  const openFiltersFromStrip = useCallback(() => openFilters(), [openFilters])
  // ── screen identity, continued (`current` and the saved screens are read above the scan) ──
  const [askName, nameDialog] = useNameDialog()
  // {id, name, kind, spec}. Rehydrated from this tab's named screens when the spec this
  // mount opened on still matches one (List→Table→List remounts this component). A bare
  // arrival carries no spec to match, so it lands on the first pinned screen as before.
  useEffect(() => { if (current && !home.keep) rememberNamed(current) }, [current, home])
  // Spec changes made here (drawer, sort, undo, picking a screen) keep the name, shown as
  // edited. Any other change came from outside: back/forward, the `S:<id>` door, a shared
  // link. Those are named from this tab's named screens or the starter and saved screens
  // when the spec matches one, and lose the old name when it does not.
  const localEdit = useRef(false)
  const acted = useRef(false) // the member set a screen here (a widget keeps it; landing on one does not count)
  const ed = useMemo(() => {
    const mine = fn => (...a) => { localEdit.current = true; acted.current = true; return fn(...a) }
    return { setFilter: mine(s.setFilter), clearFilters: mine(s.clearFilters), setLogic: mine(s.setLogic),
      setSort: mine(s.setSort), applySpec: mine(s.applySpec), setColumns: mine(s.setColumns) }
  }, [s.setFilter, s.clearFilters, s.setLogic, s.setSort, s.applySpec, s.setColumns])
  const seenBase = useRef(s.baseSpec)
  const needsName = useRef(!arrivedBare.current && !current)
  useEffect(() => {
    if (seenBase.current !== s.baseSpec) {
      seenBase.current = s.baseSpec
      needsName.current = !localEdit.current
      localEdit.current = false
    }
    if (!needsName.current) return
    if (current && normalSpec(current.spec) === specKey) { needsName.current = false; return }
    const hit = readNamed()[specKey] || [...starters.map(x => ({ ...x, kind: 'starter' })), ...saved.map(x => ({ ...x, kind: 'saved' }))]
      .find(it => it.spec && normalSpec(it.spec) === specKey)
      // RS screens: a starter changed ONLY by its own quick controls is still that starter, shown as
      // edited, so its name and controls survive a refresh or Back from a full chart (the URL carries
      // the working spec, never the name). Tried last: an exact match above always wins.
      || (st => (st ? { ...st, kind: 'starter' } : null))(controlStarterFor(starters, s.baseSpec))
    if (hit) { needsName.current = false; setCurrent({ id: hit.id, name: hit.name, kind: hit.kind, spec: hit.spec }) }
    else if (current) setCurrent(null)
  }, [s.baseSpec, specKey, starters, saved, current])
  const { prefs, setPref, setPrefMerged, loading: prefsLoading, readFailed: prefsReadFailed } = usePreferences()
  // Pinned is migrated from the member's prefs, so the landing decision waits for them to answer
  // (a failed read settles too and lands on the defaults). Neither read is waited on forever.
  const [landingWaitOver, setLandingWaitOver] = useState(false)
  const [gaveUp, setGaveUp] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setLandingWaitOver(true), LANDING_WAIT_MS), g = setTimeout(() => setGaveUp(true), home.keep ? BOARD_WAIT_MS : LANDING_WAIT_MS)
    return () => { clearTimeout(t); clearTimeout(g) }
  }, [home.keep])
  const [effectivePinned, togglePin] = usePinnedScreens(prefs, starters)
  // RS screens: a starter opened before its controls or the member's remembered choices were known (a
  // last-used screen lands from localStorage, ahead of both reads): its id, until they answer.
  const freshOpen = useRef(null)
  const applyScreen = (spec, item) => {
    // A starter with quick controls opens with the member's remembered choices already laid over
    // its spec (preference `screener_rs_controls`): one applySpec, so one scan. `current` keeps the
    // starter's OWN spec, so a remembered choice reads as the edit it is.
    let working = spec
    freshOpen.current = null
    // `exact`: a widget drew this very spec, and what it drew is what opens.
    if (item && item.kind !== 'saved' && !item.exact) {
      const st = starters.find(x => String(x.id) === String(item.id))
      // A choice named WITH the open (unit U11: UCT Agent's "open RS New Highs for today" hands
      // `item.choices`, { controlId: optionId }) goes over the remembered ones for this open. Only
      // options the starter itself offers count. It is not written to the member's preference: a
      // tap on the quick control is what remembers a choice, and Reset still returns the screen.
      const asked = st?.controls ? offeredChoices(st, item.choices) : null
      if (savedLoaded && !prefsLoading) {
        if (st?.controls) working = specWithChoices(spec, st, { ...choicesFor(parsePref(prefs[RS_CONTROLS_PREF], null), item.id), ...asked })
      } else if (asked) working = specWithChoices(spec, st, asked)
      else freshOpen.current = String(item.id)
    }
    ed.applySpec(working)
    setCurrent({ id: item.id, name: item.name, kind: item.kind, spec, ...rsExtras(item) })
  }
  // A quick control edits the working spec through the same editor as the Filters drawer, and
  // the choice is remembered for this member and this screen.
  const chooseOption = (control, option) => {
    freshOpen.current = null
    applyOption(ed, control, option)
    if (rsStarter) setPrefMerged(RS_CONTROLS_PREF, stored => withChoice(stored, rsStarter.id, control.id, option.id))
  }
  // Reset: the starter's own spec again, and nothing remembered for it.
  const resetControls = () => {
    if (!rsStarter) return
    freshOpen.current = null
    ed.applySpec(rsStarter.spec)
    setCurrent({ id: rsStarter.id, name: rsStarter.name, kind: 'starter', spec: rsStarter.spec, ...rsExtras(rsStarter) })
    setPrefMerged(RS_CONTROLS_PREF, stored => withoutChoices(stored, rsStarter.id))
  }
  // A screen the member chose is the one the next open lands on. Landing itself goes through
  // applyScreen, so a member who only ever landed is still a first-timer.
  // (A widget keeps its own choice. If it moved the last-used screen, a neighbour that has none of its
  // own would open on it next time.) `stay`: the stock to stand on there, if the list has it; else its first.
  const chooseScreen = (spec, item, stay = null) => { if (!home.keep) writeLastScreen(uid, { ...item, spec }); sel.stayOn(stay); applyScreen(spec, item) }
  // Landing on a screen, as opposed to the member choosing one: nothing is kept for it.
  const land = fn => { const was = acted.current; fn(); acted.current = was }
  // ── landing (owner decision 2026-11-10, Perf 3) ────────────────────────
  // A bare first open (no spec, no door, no filter set) lands at once: on the member's last-used
  // screen, or on the first pinned screen for a first-timer. No count is waited on; the screen
  // count and the menu's counts arrive into a page already showing its list.
  //  · A last-used screen starts immediately, from localStorage. When the server answers it stands
  //    unless the member has already acted or that screen no longer exists (then the default).
  //  · Perf 3: the pinned screens as the server last answered them are kept in localStorage, so a
  //    first-timer on a known browser also starts at once. When the server answers, its first
  //    pinned screen replaces the seeded one unless the member has already pressed a key or the
  //    pointer, or scrolled (or the spec moved by any other door). The seed is per member, and
  //    the switch is bounded by LANDING_WAIT_MS: a later answer never moves the screen.
  //  · With neither, the choice waits for the saved screens AND the prefs Pinned is migrated from.
  const [landPhase, setLandPhase] = useState(() => (arrivedBare.current ? 'pick' : 'final')) // 'pick' | 'reconcile' | 'final'
  const landedOn = useRef(null)
  const seedKept = useRef(false)   // the screen on view was chosen from the seed and kept
  const touched = useRef(false)
  const late = useRef(false)
  const uid = useContext(AuthContext)?.user?.id
  const seedItems = useMemo(() => (arrivedBare.current ? readLandingSeed(uid) : null), []) // eslint-disable-line react-hooks/exhaustive-deps -- read once, at mount
  const lastUsed = useMemo(() => (arrivedBare.current && !home.nth ? readLastScreen(uid) : null), []) // eslint-disable-line react-hooks/exhaustive-deps -- read once, at mount
  const landedFromLast = useRef(false)
  const serverReady = savedLoaded && (!prefsLoading || landingWaitOver)
  const serverAnswered = savedLoaded && !prefsLoading
  const serverItems = useMemo(() => effectivePinned.map(id => {
    const st = starters.find(x => String(x.id) === String(id))
    if (st) return { ...st, kind: 'starter' }
    const sv = saved.find(x => String(x.id) === String(id))
    return sv ? { ...sv, kind: 'saved' } : null
  }).filter(Boolean), [effectivePinned, starters, saved])
  // A second bare widget on a board lands on the member's next pinned screen, and past those on the
  // next starter, so two lists never open as the same list twice.
  const landOn = items => {
    if (!home.nth) return defaultLanding(items)
    const more = starters.filter(x => !x.hidden && !(items || []).some(it => String(it.id) === String(x.id))).map(x => ({ ...x, kind: 'starter' }))
    return [...(items || []), ...more][home.nth] || defaultLanding(items)
  }
  // The server's answer is remembered for the next open (only once both reads have answered).
  useEffect(() => { if (serverAnswered) writeLandingSeed(uid, serverItems) }, [serverAnswered, uid, serverItems])
  const landingItems = landPhase === 'pick' ? (serverReady ? serverItems : seedItems)
    : landPhase === 'reconcile' && serverAnswered ? serverItems : null
  useEffect(() => {
    if (landPhase === 'final') return
    if (landPhase === 'pick') {
      // A member who already chose a screen or set a filter wins.
      if (current || Object.keys(s.filters).some(k => s.filters[k] && !POOL_KEYS.includes(k))) { setLanded(true); setLandPhase('final'); return }
      if (lastUsed) {
        setLanded(true)
        land(() => applyScreen(lastUsed.spec || { filters: [] }, lastUsed))
        landedOn.current = lastUsed
        landedFromLast.current = true
        seedKept.current = true
        setLandPhase('reconcile')
        return
      }
      // On a board the wait ending shows every stock, and the screens may still come: an untouched list
      // then opens on its screen after all. (The page keeps its rule: a late answer never moves it.)
      if (!landingItems) {
        if (gaveUp) { setLanded(true); if (!home.keep || savedError || touched.current) setLandPhase('final'); else late.current = true }
        return
      }
      if (late.current && touched.current) { setLandPhase('final'); return }
      const hit = landOn(landingItems)
      setLanded(true)
      if (hit) land(() => applyScreen(hit.spec || { filters: [] }, hit))
      landedOn.current = hit
      seedKept.current = !serverReady && !!hit
      setLandPhase(serverReady || !hit ? 'final' : 'reconcile')
      return
    }
    // reconcile: the choice stands once the member has touched the page or the spec moved.
    const was = landedOn.current
    if (touched.current || landingWaitOver || normalSpec(s.baseSpec) !== normalSpec(was.spec)) { setLandPhase('final'); return }
    if (!serverAnswered) return
    setLandPhase('final')
    // A failed read says nothing about the screen: keep it, and let the kept-screen effect look
    // again if a later read answers.
    if (savedError) return
    if (landedFromLast.current) {
      seedKept.current = false
      const srv = [...starters, ...saved].find(it => String(it.id) === String(was.id))
      if (!srv) {
        const hit = landOn(serverItems)
        if (hit) land(() => applyScreen(hit.spec || { filters: [] }, hit))
        else setCurrent(null)
      } else if (!sameScreen(srv, was)) {
        // Untouched, so the member sees the screen as it now is, and the next open starts there.
        const now = { ...srv, kind: was.kind }
        if (!home.keep) writeLastScreen(uid, now)
        land(() => applyScreen(srv.spec || { filters: [] }, now))
      }
      return
    }
    if (!landingItems) return
    const hit = landOn(landingItems)
    if (hit && !sameScreen(hit, was)) { seedKept.current = false; land(() => applyScreen(hit.spec || { filters: [] }, hit)) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landPhase, landingItems, landingWaitOver, gaveUp, serverReady, serverAnswered, savedError, current, s.filters, s.baseSpec, starters, saved, serverItems])
  // A seeded screen the page kept (the member touched it, or the server answered past the cap)
  // may be an OLD copy of that screen: when the server's copy under the same id has another spec,
  // the screen on view is that screen EDITED, never silently labelled as the current version.
  useEffect(() => {
    if (landPhase !== 'final' || !seedKept.current || !serverAnswered || savedError) return
    seedKept.current = false
    const was = landedOn.current
    const srv = [...starters, ...saved].find(it => String(it.id) === String(was?.id))
    if (!srv) {
      // The screen is gone: the list stays, but nothing may keep pointing Save or Rename at it.
      setCurrent(c => (c && String(c.id) === String(was?.id) ? null : c))
      return
    }
    if (!sameScreen(srv, was)) {
      setCurrent(c => (c && String(c.id) === String(srv.id) ? { ...c, name: srv.name, spec: srv.spec || { filters: [] } } : c))
    }
  }, [landPhase, serverAnswered, starters, saved, savedError])
  // RS screens: a starter that landed before its controls and the member's remembered choices
  // were known gets those choices once both reads have answered and the landing is settled. Only
  // while the screen is still exactly as it landed: a member who has touched the page, edited the
  // screen or moved on keeps what they see (the landing's own rule).
  useEffect(() => {
    const id = freshOpen.current
    if (!id || landPhase !== 'final' || !savedLoaded || prefsLoading) return
    freshOpen.current = null
    if (touched.current || !current || String(current.id) !== id || normalSpec(current.spec) !== specKey) return
    const st = starters.find(x => String(x.id) === id)
    const choices = st?.controls ? choicesFor(parsePref(prefs[RS_CONTROLS_PREF], null), id) : null
    if (!choices) return
    for (const control of controlsOf(st)) {
      const option = control.options.find(o => o && o.id === choices[control.id])
      if (option && !option.default) land(() => applyOption(ed, control, option))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the landing settles and the two reads answer; `prefs` and `ed` are read as of that render
  }, [landPhase, savedLoaded, prefsLoading, current, specKey, starters])
  // A widget's screen, kept in the widget. A bare one keeps nothing until the member sets a screen in it.
  const { keep } = home
  useEffect(() => {
    if (!keep || !acted.current) return
    keep({ spec: s.baseSpec, screen: current ? { id: current.id, name: current.name, kind: current.kind, spec: current.spec, ...rsExtras(current) } : null })
  }, [keep, s.baseSpec, current])
  // ...and it follows the screen it names. A saved screen changed elsewhere (another widget, the phone)
  // changes here while this copy is unedited; edited here, it stays as it is and reads as edited. One
  // that was deleted leaves its filters behind under no name. One the Create box made was never on the server.
  useEffect(() => {
    if (!keep || landPhase !== 'final' || !savedLoaded || savedError || !current || current.kind === 'made') return
    const srv = [...starters, ...saved].find(it => String(it.id) === String(current.id))
    if (!srv) { setCurrent(null); return }
    if (sameScreen(srv, current)) { if (srv.name !== current.name) setCurrent({ ...current, name: srv.name }); return }
    if (isEdited) setCurrent({ ...current, name: srv.name, spec: srv.spec || { filters: [] } })
    else applyScreen(srv.spec || { filters: [] }, { ...srv, kind: current.kind })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the member's screens answer or change, never for an edit made here
  }, [keep, landPhase, savedLoaded, savedError, starters, saved])
  const markTouched = () => { touched.current = true }
  const myScans = useMemo(() => ((meta?.filters || []).find(f => f.key === 'scan')?.scans || [])
    .filter(x => x?.def_hash).map(x => ({ hash: x.def_hash, name: x.name || 'Untitled scan' })), [meta])
  const applyScanFilter = (hash, name) => {
    // Adds to any scan filter already on, as ScannerShell's escape hatch does.
    const cur = s.filters?.scan, add = { value: hash, label: name }
    const { key: _key, ...both } = cur ? { ...joinScans(cur, add), label: ownOf(cur).length ? cur.label : name } : { op: 'in', ...add }
    ed.setFilter('scan', both)
  }

  // ── empty-state undo ─────────────────────────────────────────────────
  const undoLast = () => {
    const u = lastChange?.undo
    if (!u?.baseSpec) return
    ed.applySpec(u.baseSpec)
    // applySpec carries the current pool forward on purpose; an undo restores the old one exactly.
    for (const k of POOL_KEYS) ed.setFilter(k, u.filters?.[k] || null)
  }

  // ── exports ──────────────────────────────────────────────────────────────
  const [serverExport, setServerExport] = useState(null)
  useEffect(() => { let live = true; exportQuota().then(q => { if (live) setServerExport(q) }); return () => { live = false } }, [])
  const outColumns = tableKeys ? ['ticker', ...(tableSetup ? ['base_render'] : []), ...tableKeys] // a table is exported as it is shown
    : fileColumns(s.baseSpec, meta, askGroups ? GROUP_FIELDS : [])
  const shownSpec = part ? { ...s.baseSpec, only: part } : s.baseSpec // the stocks on show: what is exported, handed over and frozen
  const exportBody = { ...shownSpec, columns: outColumns }
  const exportName = () => fileNameOf(`${current?.name || 'Custom screen'}${isEdited ? ' (edited)' : ''}`, marketDay()) // as the head of the list says it
  const serverExportAs = async format => {
    try {
      const out = await downloadExport('/api/exports/screener', { method: 'POST', format, name: exportName(), body: { ...exportBody, labels: fileHeads(outColumns, colLabel) } })
      say(`Exported ${fmtN(out.rows)} rows (${format.toUpperCase()})`)
      exportQuota().then(setServerExport)
    } catch (e) { say(`${e?.message || 'Export failed.'} Nothing was downloaded.`) }
  }
  const exportCsv = async () => {
    if (serverExport) { await serverExportAs('csv'); return }
    try {
      const out = await exportScreen({ spec: exportBody, columns: outColumns, labels: fileHeads(outColumns, colLabel), fileName: exportName() })
      say(`Exported ${fmtN(out.rows)} rows${out.truncated ? ' (capped at 5,000)' : ''}`)
    } catch { say('Export failed. Nothing was downloaded.') }
  }

  // Every stock of the open screen, not only the ones loaded so far. Throws when the server does not answer.
  const everyTicker = async () => (await fetchAllRows({ ...shownSpec, columns: ['ticker'] })).rows.map(r => r.ticker)

  // ── save outcomes (spec §8.1): each offered only when its door is open ───
  const doors = useSaveDoors()
  const scanReceipts = useMemo(() => joinedScanReceipts({
    scans: (meta?.filters || []).find(f => f.key === 'scan')?.scans, scanJoins: listed?.scan_joins,
  }), [meta, listed])
  const saveAsScreen = async () => {
    const name = await askName({ title: 'Save as a screen', label: 'Screen name', initial: current?.kind === 'saved' ? '' : current?.name || '',
      note: !pending && total === 0 ? ZERO_MATCH_NOTE : undefined })
    if (!name) return
    const out = await createScreen(name, s.baseSpec)
    refresh()
    if (!out.ok) { say(out.error); return }
    acted.current = true
    setCurrent({ id: out.screen?.id, name, kind: 'saved', spec: s.baseSpec })
    say(`Saved "${name}"`)
  }
  const saveChanges = async () => {
    const out = await updateScreen(current.id, { spec: s.baseSpec })
    refresh()
    if (!out.ok) { say(out.error); return }
    setCurrent(c => ({ ...c, spec: s.baseSpec }))
    if (!home.keep) writeLastScreen(uid, { ...current, spec: s.baseSpec })
    say(`Saved changes to "${current.name}"`)
  }
  const rename = async () => {
    const name = await askName({ title: 'Rename this screen', label: 'Screen name', initial: current.name, submitLabel: 'Rename' })
    if (!name || name === current.name) return
    const out = await updateScreen(current.id, { name })
    refresh()
    if (!out.ok) { say(out.error); return }
    setCurrent(c => ({ ...c, name }))
    say(`Renamed to "${name}"`)
  }
  const frozenList = async () => {
    const name = await askName({ title: "Save today's list", label: 'Watchlist name', initial: current?.name || 'Screen results' })
    if (!name) return
    say(await saveFrozenList(shownSpec, name))
    refresh()
  }
  const standingAlert = async () => {
    const name = await askName({ title: 'Alert me on new names', label: 'Alert name', initial: current?.name || 'My screen', submitLabel: 'Set alert' })
    if (!name) return
    say(await saveStandingAlert(s.baseSpec, name))
    refresh()
  }
  const toNotebook = async () => {
    // A capture pairs the screen with its rows: never the new screen with the old rows.
    if (pendingRef.current) return
    say('Saving…')
    say(await saveToNotebook(buildScreenerCapture({
      // With New only on, the capture is what is on screen: the new rows and their count.
      meta, filters: s.filters, visibleColumns: outColumns.filter(c => columns.includes(c)), displayRows: listRows, livePrices: prices, only,
      spec: { filters: s.filters, sort: s.sort, view: s.view, columns: s.columns, rank: s.rank },
      total: newOnlyOn ? listRows.length : shownTotal, snapshotDate: listed?.snapshot_date, snapshot: listed?.snapshot, scanReceipts,
    })))
  }
  const hasResult = !!result && total != null

  // ── derived view state ───────────────────────────────────────────────────
  const filterCount = countFilters(s.filters) + (s.logic ? 1 : 0)
  const selected = sel.selected
  // B5: the strip reads the same live price the row and the pane header show.
  // S5: read as primitives, so a fresh price object for an unchanged price changes nothing.
  const selLive = selected ? prices[selected.ticker] : null
  const selPx = selLive?.price
  const selChg = selLive?.change_pct
  const snapshotDate = listed?.snapshot_date
  // RS screens: facts about the selected row the screen did not test (its Setup words, the age of
  // its RS high, how far it is below its own high, its place), as notes after the filter checks.
  const rsFacts = useMemo(() => (rsRow && selected ? rowFacts(selected, rsRow) : null), [rsRow, selected])
  const naming = !meta && !metaError
  const why = useMemo(() => (naming ? namingOf(countFilters(shown.filters) + (shown.logic ? 1 : 0)) : whyItsHere({ filters: shown.filters, logic: shown.logic, rank: shown.rank, metaFilters: meta?.filters,
    row: selected || {}, live: selected ? livePriceOf(selected, Number.isFinite(selPx) ? { price: selPx, change_pct: selChg } : null) : null, snapshotDate, facts: rsFacts })),
  [naming, shown.filters, shown.logic, shown.rank, meta, selected, selPx, selChg, snapshotDate, rsFacts])
  // S3: the screen menu counts each screen in the member's universe/list.
  const poolKey = JSON.stringify(poolOf(s.baseSpec))
  const pool = useMemo(() => JSON.parse(poolKey), [poolKey])
  const lists = useMemo(() => poolOptions(meta), [meta])
  const order = sortOf(s), sortKey = order?.key // null: the list's ranking orders it
  // Structures the rows on screen were screened for: read from the ANSWERED filters, so a
  // structure being edited in the drawer does not relabel rows that answer the previous screen.
  const structures = useMemo(() => ({ matched: activeStructures(shown.filters, meta?.filters), labels: structureLabels(meta?.filters), descs: structureDescs(meta?.filters), fact: rowFact(shown.filters, meta?.filters) }),
    [shown.filters, meta])
  const colLabel = k => plainColumnLabel(k) || (meta?.filters || []).find(f => f.key === k || f.column === k)?.label || bareName(k)
  const sortArrow = s.sort?.dir === 'asc' ? '↑' : '↓'
  // A ranked screen is "Your ranking" and a sorted one names its column, unless the open starter
  // names its own order and the working spec still carries it (unit U7: UCT RS Leaders reads
  // "RS Rating"; unit U12: from its plain sort, now that the server keeps the list).
  const ranking = s.rank && (rankLabelOf(rsStarter, s.rank) || rankedBy(rsStarter, s.rank, colLabel) || 'Your ranking')
  const sortLabel = ranking && !order ? ranking : sortLabelOf(rsStarter, s) || `${colLabel(sortKey) || 'Default'} ${sortArrow}`
  // The order the list came with stands first in the menu, so there is a way back to it after a press on a heading: many
  // go by a number that is none of their columns ("On several lists").
  const came = current?.spec?.sort
  const own = ranking ? { label: ranking, hint: order ? undefined : '↓' }
    : came?.key ? { label: sortLabelOf(rsStarter, { sort: came }) || colLabel(came.key), sort: came, hint: came.key === sortKey ? sortArrow : undefined } : null
  // The sortable set is the view's columns from meta (the server sorts by any snapshot column),
  // restricted to NUMERIC ones: a text column sorts alphabetically, so "Structure ↓" ran Z→A.
  // A column is numeric when meta carries a range filter over it — the type is the server's,
  // never a list typed here. The default sort is always offered; a text sort set elsewhere still
  // shows in the trigger and "Reverse order" still flips it.
  const sortKeys = sortableColumns({ meta, columns: s.visibleColumns || result?.view_columns || [], sortKey, defaultKey: DEFAULT_SORT.key })
  const sortMenu = (
    <Menu label={`Sort: ${sortLabel}`} trigger={<>Sort <span className={styles.listHeadValue}>{sortLabel}</span><Down /></>}
      triggerClassName={`${styles.linkBtn} ${styles.choice}`} width={240} testId="focus-sort-menu">
      <MenuHeading>Sort by</MenuHeading>
      {own && <MenuItem hint={own.hint} onSelect={() => ed.setSort(own.sort || null)}>{own.label}</MenuItem>}
      {sortKeys.filter(k => k !== own?.sort?.key && colLabel(k) !== own?.label).map(k => (
        <MenuItem key={k} hint={k === sortKey ? sortArrow : undefined}
          onSelect={() => ed.setSort({ key: k, dir: k === sortKey ? s.sort.dir : firstWay(k) })}>{colLabel(k)}</MenuItem>
      ))}
      {order && (
        <MenuItem onSelect={() => ed.setSort(nextSort({ key: sortKey, dir: s.sort?.dir }, sortKey))}
          hint={s.sort?.dir === 'asc' ? '↓' : '↑'}>Reverse order</MenuItem>
      )}
    </Menu>
  )
  const [density, setDensity] = useState(() => (readLS(DENSITY_KEY, 'compact') === 'comfortable' ? 'comfortable' : 'compact'))
  const [showCompany, setShowCompany] = useState(() => readLS(COMPANY_KEY, '0') === '1')

  // The first night (the saved-screens payload's `rs_pending`): an RS screen that came back empty
  // because the lists have not been built yet. It says so in the server's words, and neither the
  // coverage sentence ("11,176 stocks have no RS Rating") nor the filter pills are shown: both
  // describe a screen that ran, and this one has nothing to run on yet. Only while it IS empty,
  // so a page left open over the run shows the list the moment the scan brings one back.
  // `rsStarter` is ANY open starter; one of the RS screens is a starter that carries the contract's
  // `controls`, `row` or `empty`, and only those wait on the pass.
  const rsWaiting = total === 0 && !error && rsStarter && (rsStarter.controls || rsStarter.row || rsStarter.empty)
    && rsPending && typeof rsPending.text === 'string' && rsPending.text ? rsPending : null
  const drops = []
  if (!rsWaiting && coverageHasDrop(listed?.coverage)) {
    // Said as the ordinary fact it usually is: on any RS screen thousands of names have no
    // rating to compare, and "could not be checked" read as broken data on the first screen a
    // member opens (member walk, 2026-10-17: 7,765 on the default Leaders screen).
    // 2026-11-14: this said "N smaller stocks ... RS Rank covers stocks over about $300M in
    // market cap", which is true only of the hourly rank (rs_ranking's cap universe). Under
    // RS_RANK_IBD_ENABLED the column is the nightly rating, which covers every stock with
    // enough price history, and neither the scan answer nor /api/auth/me says which of the two
    // this page is showing. So the sentence is the one that is true of both.
    // 2026-11-15: "no RS Rating" was said of every screen that filters on the rating, whatever
    // the rows were missing. On UCT RS Leaders (twelve filters) it read "10,811 stocks have no RS
    // Rating" on a morning when 231 had none. The receipt now names the columns that were blank
    // (`missing_keys`), and the rating is blamed only when it is the one column that was. An
    // answer without that map (an older server) keeps the sentence it had.
    const n = fmtN((listed.coverage.dropped || 0) + (listed.coverage.not_computable || 0))
    const missing = listed.coverage.missing_keys
    const blank = missing && typeof missing === 'object' && !Array.isArray(missing)
      ? Object.keys(missing).filter(k => missing[k] > 0) : null
    const ratingOnly = blank ? blank.length === 1 && blank[0] === 'rs_rank' : !!s.filters?.rs_rank
    // `dropped` is the scan's stale gate (query.coverage_for): a stock whose daily bars stopped
    // more than ten sessions behind the snapshot. When that is every stock the count holds, no
    // filter was missing a value, and the line says what did happen.
    // (inside `coverageHasDrop`, so with nothing not-computable the count is all dropped rows)
    const staleOnly = !(listed.coverage.not_computable > 0)
    drops.push(staleOnly
      ? `${n} stocks have no recent price data, so they are not in this list.`
      : ratingOnly
      ? `${n} stocks have no RS Rating, so they are not in this list.`
      : `${n} stocks have no value for one of these filters, so they are not in this list.`)
  }
  for (const r of scanReceipts) {
    if (coverageHasDrop(r.latest)) drops.push(`The scan filter ${r.label} could not check ${fmtN((r.latest.dropped || 0) + (r.latest.not_computable || 0))} stocks in its last run.`)
  }

  // With no list on screen (a scan error, an empty screen) there is nothing to step: close.
  const listShowing = !error && !!result && total !== 0
  // ── RS screens: the header line, the first-visit line, the starter's own empty state ──
  // The line stays while a new answer is on its way (dimmed with the list, so nothing jumps); the
  // sector sentence is said only of rows that answer the screen on view.
  const rsHeadOn = !!rsRow && listShowing
  const rsAsOf = useMemo(() => (rsHeadOn ? ratingsAsOf(rows) : ''), [rsHeadOn, rows])
  const rsShare = useMemo(() => (rsHeadOn && !pending && String(rsStarter?.id) === RS_LEADERS_ID ? sectorShare(rows) : ''), [rsHeadOn, pending, rsStarter, rows])
  // On an RS screen the list's new/dropped line moves up into that header line (one copy, never two).
  // Unit U12: on an RS screen each dropped name says the first rule it now fails. One batched row
  // read, asked only when the popover opens (NewTodayLine), judged against the screen the rows on
  // view answer. A screen without `row` passes no asker and its popover is the one it was.
  const reasonFilters = shown.filters
  const metaFiltersAll = meta?.filters
  const reasonsFor = useMemo(() => (rsRow
    ? names => droppedReasons(names, { filters: reasonFilters, metaFilters: metaFiltersAll, steady: rsSteady })
    : null), [rsRow, reasonFilters, metaFiltersAll, rsSteady])
  const newLine = <NewTodayLine nt={nt} newOnly={newOnlyOn} onToggleNewOnly={() => setNewOnly(v => !v)} reasonsFor={reasonsFor} />
  const newLineShows = nt?.state === 'ok' || nt?.state === 'live_screen'
  const newLineSays = nt?.state === 'ok' ? `${nt.entered?.length || 0} new · ${nt.exited?.length || 0} dropped` : '' // how long it is
  const newWaits = nt?.state === 'live_screen'
  // Shown until dismissed, and only once the preferences have answered, so it never flashes at a
  // member who dismissed it (a refused read says nothing either way, so it stays hidden).
  // Unit U12: only on a LIST screen (`row.list`). Its sentence is "The strongest liquid stocks,
  // ranked...", which is not what RS exit warnings shows.
  const rsNoteOn = !!rsRow?.list && !prefsLoading && !prefsReadFailed && !parsePref(prefs[RS_NOTE_PREF], null)
  // The market caution line (unit U8): the state the saved-screens payload carries, on a screen
  // whose starter has `row`, until the member hides it for today (rsMarket.js says how that is
  // kept). `normal`, no state and a payload without the key draw nothing.
  const marketLine = useMemo(() => marketLineOf(rsMarket), [rsMarket])
  const [marketHidden, setMarketHidden] = useState(readMarketHidden)
  const rsMarketOn = !!rsRow && !!marketLine && marketHidden !== marketLine.key
  const hideMarketLine = () => { writeMarketHidden(marketLine.key); setMarketHidden(marketLine.key) }
  // "Tell me what joins and leaves" (unit U13): one switch at the end of the header line, on a
  // screen whose starter has `row`, only while the saved-screens payload says the daily message
  // is available (rsAlerts.js). Keyed by the screen, so a refusal is never shown under another.
  const rsAlertSet = useMemo(() => rsAlertsOf(rsAlerts), [rsAlerts])
  const rsAlertId = rsRow && rsAlertSet && rsStarter?.id != null ? String(rsStarter.id) : null
  const alertToggle = rsAlertId
    ? <RsAlertToggle key={rsAlertId} screenName={rsStarter.name} on={rsAlertSet.subscribed.has(rsAlertId)} onSet={on => setRsAlert(rsAlertId, on)} />
    : null
  // The same switch for a host that draws it in a menu (the Screener workspace).
  const rsAlert = rsAlertId ? { on: rsAlertSet.subscribed.has(rsAlertId), set: on => setRsAlert(rsAlertId, on) } : null
  // The starter's own words for "nothing today", while the screen is still the starter's: once the
  // member has changed it, the sentence is no longer about what they asked, and today's state
  // (which filter to drop) is the honest one.
  const rsEmpty = total === 0 && rsStarter?.empty && typeof rsStarter.empty.text === 'string' && current
    && normalSpec(answered.shown?.baseSpec || s.baseSpec) === normalSpec(current.spec) ? rsStarter.empty : null
  // An action names a control and one of its options, or another starter to open. One that
  // points at something this payload does not have is not offered.
  const rsEmptyActions = (rsEmpty && Array.isArray(rsEmpty.actions) ? rsEmpty.actions : []).map(a => {
    if (!a || typeof a.label !== 'string' || !a.label) return null
    if (a.open) {
      const st = starters.find(x => String(x.id) === String(a.open))
      return st ? { label: a.label, run: () => chooseScreen(st.spec || { filters: [] }, { ...st, kind: 'starter' }) } : null
    }
    const control = rsControls.find(c => c.id === a.control)
    const option = control?.options.find(o => o && o.id === a.option)
    return option ? { label: a.label, run: () => chooseOption(control, option) } : null
  }).filter(Boolean)
  // B5-style primitive: the pane gets the selected row's theme NAME, so a step re-renders only it.
  const selTheme = selected ? themeData[selected.ticker] || null : null
  const paneProps = { row: selected, livePx: selPx, liveChg: selChg, why, onOpenFilters: openFiltersFromStrip, onFlag: paneFlag, theme: selTheme,
    isFlagged: selected ? isFlagged(selected.ticker) : false, onWatch: paneWatch, onNavKey: paneNavKey,
    structures, busy: pending }

  return {
    meta, metaError, retryMeta, s, landed, setRetryNonce, saved, starters, savedError, savedLoaded, refresh, current,
    setCurrent, rsControls, rsRow, rsSteady, result, isLoading, error, count, countLoading, countError, answered, rows,
    total, rowsKey, lastChange, pending, listed, shown, byGroup, rsRowShown, shownTotal, hasMore, themeData, prices, liveSortOn,
    setLiveSortOn, liveSortEligible, displayRows, isEdited, newSet, newOnlyOn, listRows, listHasMore, toast, armToast,
    say, holdToast, watch, pageRef, focusList, pickList, sel, radar, filtersOpen, setFiltersOpen, openFilters,
    onListKeyDown, askName, nameDialog, ed, setPref, effectivePinned, togglePin, applyScreen, chooseOption,
    resetControls, chooseScreen, markTouched, myScans, applyScanFilter, undoLast, serverExport, serverExportAs,
    exportCsv, everyTicker, doors, saveAsScreen, saveChanges, rename, frozenList, standingAlert, toNotebook, hasResult, filterCount,
    selected, pool, lists, structures, sortLabel, sortMenu, density, setDensity, showCompany, setShowCompany, rsWaiting,
    drops, listShowing, rsHeadOn, rsAsOf, rsShare, newLine, newLineShows, newLineSays, newWaits, rsNoteOn, marketLine, rsMarket, rsMarketOn,
    tableKeys, tableOwn, hideMarketLine, alertToggle, rsAlert, rsEmpty, rsEmptyActions, onOpen, paneProps,
  }
}
