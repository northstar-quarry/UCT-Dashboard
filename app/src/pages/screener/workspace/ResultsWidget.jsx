// A Results widget: one screen and the stocks it finds. It holds its own screen (its options), so a
// board can have as many different ones as fit. The logic is the Screener page's own (useFocusScreen);
// this file is only how it sits in a widget: the screen's name in the frame's title row, one line of
// controls, the list, and one line under it.
import { Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../../components/ui/UIcon'
import lazy from '../../../utils/lazyWithRetry'
import { UctHeaderSlotContext, useUctHeaderSlotAlways } from '../../charts/uctHeaderSlot'
import { useWorkspace } from '../../charts/WorkspaceContext'
import useGroupRowPress from '../../charts/useGroupRowPress'
import useNameNextRows from '../../../components/chart/useNameNextRows'
import { useListPointer } from '../../../components/chart/useRowPress'
import { listPressOn } from '../../../components/chart/listPressSwitch'
import { scanErrorText, scanErrorReportable } from '../shell/scanErrorText'
import FlaggedActions from '../shell/FlaggedActions'
import { useIsTouch } from '../../../hooks/useBreakpoint'
import useFocusScreen from '../focus/useFocusScreen'
import { FloatMenusContext } from '../focus/floatMenus'
import ScreenMenu from '../focus/ScreenMenu'
import FiltersDrawer from '../focus/FiltersDrawer'
import SaveMenu from '../focus/SaveMenu'
import DataReceipt from '../focus/DataReceipt'
import ResultList from '../focus/ResultList'
import WhyNotHere from '../focus/WhyNotHere'
import { capToTopN } from '../focus/counts'
import { POOL_KEYS } from '../focus/screenHome'
import { ListSkeleton, EmptyState, ErrorState } from '../focus/FocusStates'
import { RsEmptyState, RsMarketLine } from '../focus/RsScreenParts'
import Menu, { MenuItem, MenuDivider, MenuHeading } from '../focus/Menu'
import { RS_ALERT_FAILED, RS_ALERT_LABEL } from '../focus/rsAlerts'
import focus from '../focus/FocusScreener.module.css'
import { cleanBag } from './boardModel'
import ControlMenus from './ControlMenus'
import { flagWords, setupWords } from '../focus/rsRows'
import useActs from './useActs'
import useMarketNote from './marketNote'
import { createWidgetHome, keptIn } from './widgetHome'
import { WAITING, readPart, useBus, useScreenerBoard } from './screenBus'
import { inkStyle, lookStyle, showsIn } from './widgetLook'
import { nextSort } from '../../../lib/presentation/dataGrid'
import { cleanColumns, columnsForScreen, describeColumns, sortShownAs, tableLayout } from '../focus/tableColumns'
import { sortOf } from '../focus/rsScreens'
import { groupDay } from '../focus/itsGroup'
import { firstWay } from '../focus/sortKeys'
import ColumnChooser from './ColumnChooser'
import { TableHead, TableRow } from './TableRows'
import tableCss from './Table.module.css'
import useOpenSettings from './useOpenSettings'
import { NoneLeft, PartsLine } from './ListParts'
import { rulesIn } from '../focus/ownRules'
import OwnProgress from './OwnProgress'
import { useOwnList } from './useOwnRules'
import LineHead from './LineHead'
import { LINE_NUMBERS, lineStyle } from './lineColumns'
import StockMenu from './StockMenu'
import useStockMarks from './useStockMarks'
import { rulesOf } from './analysis/asks'
import AsOfPicker from '../../charts/widgets/AsOfPicker'
import { useAsOfInfo } from '../../charts/widgets/scanLibrary'
import WidgetSettings from './WidgetSettings'
import { RESULTS } from './widgetTypes'
import css from './Widgets.module.css'

const ScreenerChartGrid = lazy(() => import('../focus/ScreenerChartGrid')) // the charts and their settings come with it
const PastDay = lazy(() => import('./PastDay')) // the Charts scanner's past-date list
const NO_ROWS = Object.freeze([])
const SHOW_AS = [['line', 'List'], ['table', 'Table'], ['charts', 'Charts']]

// "7 new · 7 dropped" stands beside the list's name where there is room for both, and under the list where there is not: a
// name is never cut for it. Read off the name as it is drawn, before the first paint. The answer is 'line' (a hairline between the
// two), 'close' (no room for the hairline) or null, and only that is kept, so a drag draws the list a few times at most.
const AROUND = { line: 27, close: 18 }, PER_LETTER_SAID = 6.1 // px: what stands around the two texts, and a letter of the second
function useRoomBeside(row, name, said) {
  const [room, setRoom] = useState(null)
  useLayoutEffect(() => {
    const View = row?.ownerDocument.defaultView, button = row?.querySelector('[data-guide="screener.screens"]') // its own window's, for a list in one
    if (!View?.ResizeObserver || !button) return undefined
    const read = () => {
      const text = button.querySelector('span'), cut = text ? Math.max(0, text.scrollWidth - text.clientWidth) : 0
      const left = row.clientWidth - button.offsetWidth - cut - PER_LETTER_SAID * said.length
      setRoom(left >= AROUND.line ? 'line' : left >= AROUND.close ? 'close' : null)
    }
    read()
    const sized = new View.ResizeObserver(read)
    sized.observe(row); sized.observe(button)
    return () => sized.disconnect()
  }, [row, name, said])
  return room
}

// What is kept, as text: a widget that finds something else in its options than it last wrote (Undo,
// another window, a link) starts again on it.
const keptKey = opts => JSON.stringify(keptIn(cleanBag(opts)))

export default function ResultsWidget({ id, color, opts = null, onOptsChange }) {
  const { bus, visitFor } = useScreenerBoard()
  const [mine, setMine] = useState(() => ({ key: keptKey(opts), n: 0 }))
  const key = keptKey(opts)
  if (key !== mine.key) setMine({ key, n: mine.n + 1 })
  const latest = useRef(null)
  useLayoutEffect(() => { latest.current = { opts, onOptsChange } })
  const setOpts = useCallback(patch => {
    const next = cleanBag({ ...(latest.current.opts || {}), ...patch }) || {}
    latest.current.opts = next // two changes in one step (the columns, then the screen that has them) keep both
    setMine(m => ({ key: keptKey(next), n: m.n }))
    latest.current.onOptsChange?.(next)
  }, [])
  useEffect(() => { if (mine.n) bus.show(id) }, [bus, id, mine.n]) // another screen: no part of the last one
  const settings = <WidgetSettings type={RESULTS} title="Results" opts={opts} onOptsChange={next => onOptsChange?.(cleanBag(next) || {})} list />
  if (visitFor?.(id) === WAITING) return <div className={css.results} style={lookStyle(opts?.settings)}>{settings}<div className={css.body}><ListSkeleton /></div></div>
  return <>{settings}<OpenScreen key={mine.n} id={id} color={color} opts={opts || {}} setOpts={setOpts} /></>
}

function OpenScreen({ id, color, opts, setOpts }) {
  const { bus, ask, places, wanted, copy, visitFor, onKept, phone = null } = useScreenerBoard()
  const [home] = useState(() => createWidgetHome({ opts, ask, visit: visitFor?.(id) || null, keep: next => { setOpts(next); onKept?.(id) } }))
  const lead = useBus(bus, b => b.lead(color) === id)
  const drives = useBus(bus, b => b.drives(id))
  const main = useBus(bus, b => b.main() === id) // what is said once a board is said here
  const { groupSyms, setGroupSym, activeWatchlistRef } = useWorkspace()
  const past = opts.asOf || null // the past day this list is on
  const linked = groupSyms?.[color] || null
  // The only stocks on show: as pressed in the charts of this list, and what the list was made with ("UCT 50, but only
  // tech"), which is one of its own options and so is there on the next visit too.
  const shown = useBus(bus, b => b.parts(id))
  const ownKey = opts.part ? JSON.stringify(opts.part) : ''
  const own = useMemo(() => readPart(ownKey), [ownKey])
  const parts = useMemo(() => {
    const pressed = shown.filter(p => p.by !== id)
    return own ? [{ ...own, by: id }, ...pressed] : pressed.length === shown.length ? shown : pressed
  }, [shown, own, id])
  useEffect(() => { // the widgets beside the list read it off the bus
    if (JSON.stringify(shown.find(p => p.by === id)?.filters) !== JSON.stringify(own?.filters)) bus.show(id, id, own)
  }, [bus, id, shown, own])

  // A stock picked here (a click, an arrow key) goes on the colour in the same task as the press, so a
  // chart beside it switches at once; picking makes this the list its colour follows.
  const following = useRef(false)
  const picked = useRef(null) // the list a stock was last picked from
  // The stocks a pick may land on next are named to the charts on the colour, which draw one of them out of sight: the pick then
  // shows it, and draws nothing. The same path as a watchlist's rows (useRowPress.js). Not for a finger, which rests on nothing.
  const names = listPressOn('screener') && !phone && !copy
  const rowPress = useGroupRowPress(color, linked)
  const { clickCame } = rowPress
  const onMove = useCallback((row, key) => {
    clickCame()
    if (following.current) return
    picked.current = key
    bus.use(id)
    setGroupSym(color, row.ticker)
  }, [bus, id, color, setGroupSym, clickCame])
  const asTable = opts.rows === 'table', asCharts = opts.rows === 'charts'
  const { pageRef, ...x } = useFocusScreen({ groupRows: !!opts.group && !asCharts && opts.rows !== 'chips', home, warm: drives, onMove, table: asTable, tableCols: opts.cols, tableSetup: !!opts.setup,
    only: past || !parts.length ? null : parts, alsoRead: wanted?.[color] || '' })
  const { s, ed, sel, selected, listRows, rowsKey, pending, current, paneProps, setRetryNonce } = x
  // Rules in the member's own words are checked on the newest finished day when their list is opened.
  const inRules = !past && !!x.listed, listFilters = s.baseSpec?.filters
  const rulesOwn = useMemo(() => (inRules ? rulesIn(listFilters, ...parts.map(p => p.filters)) : NO_ROWS), [inRules, listFilters, parts])
  const checked = useOwnList(rulesOwn, x.listed?.scan_joins, setRetryNonce)

  // Only the list whose stock is on the chart names any, for the arrows and for the mouse alike (`drives`: it leads a colour with
  // a chart on it), and not while a watchlist of Charts' own has the arrow keys: the chart draws one stock ahead, and that one is
  // the watchlist's next. The rows of a screen being left (`pending`) are never named.
  const order = useMemo(() => listRows.map(r => r.ticker), [listRows])
  const hasKeys = () => { const last = activeWatchlistRef?.current; return last == null || !!bus.get(last) } // (boardKeys.js stepFrom)
  useNameNextRows({ sym: selected?.ticker || null, order, index: sel.index, on: names && drives && !pending && !past, mayName: hasKeys })
  const rowPointer = useListPointer(names ? rowPress : null, el => {
    const row = pending || !bus.drives(id) || !hasKeys() ? null : el.closest?.('[data-index]')
    return (row && order[row.dataset.index]) || null
  }, '[data-index]')

  // A NEW screen puts its first stock on the colour, from the leading list only. A refresh never does:
  // when the selected stock leaves the list, the chart stays on what the member was looking at.
  const announced = useRef(null)
  const ticker = selected?.ticker || null
  // Drawn again (another board, a window of its own, its settings), the list goes back to the stock it stood on.
  const stood = useRef(places?.get(id))
  // The same when part of it is shown, or all of it again: the stock is kept if it is still there.
  const partsKey = JSON.stringify(parts.map(p => p.filters)), partsWere = useRef(partsKey)
  useEffect(() => {
    if (partsWere.current === partsKey) return
    partsWere.current = partsKey
    stood.current = places?.get(id)
  }, [partsKey, places, id])
  useEffect(() => {
    if (!ticker || pending) return
    // Clicked before this ran, a moment after the rows were drawn: the click is what counts.
    // Only this once: the same screen opened again starts like any other.
    const chose = picked.current === rowsKey
    picked.current = null
    const was = chose ? null : stood.current
    stood.current = null
    const i = was ? listRows.findIndex(r => r.ticker === was) : -1
    if (i > 0) { following.current = true; sel.select(i); following.current = false }
    else places?.set(id, ticker)
    if (!lead || announced.current === rowsKey) return
    announced.current = rowsKey
    if (past || chose) return // today's first stock is not on the list being shown
    setGroupSym(color, i > 0 ? was : ticker)
  }, [lead, ticker, pending, rowsKey, color, setGroupSym]) // eslint-disable-line react-hooks/exhaustive-deps -- `listRows` and `sel` are the ones of this answer
  // The colour moved to a stock this list holds (typed on the chart, picked in another list): it is
  // selected here too. Only when the colour moves, so a refresh never pulls the selection about.
  useEffect(() => {
    if (!linked || linked === ticker) return
    const i = listRows.findIndex(r => r.ticker === linked)
    if (i < 0) return
    following.current = true
    sel.select(i)
    following.current = false
  }, [linked]) // eslint-disable-line react-hooks/exhaustive-deps -- see above

  // A past day: the same screen, rebuilt from history. Another screen opens on today, as on Charts.
  const earliest = useAsOfInfo()?.earliest || null
  const [pastCount, setPastCount] = useState(null)
  // Down past the last stock asks for more of the list once, and goes on to the first of them.
  const ahead = useRef(null) // how many there were when it asked
  useEffect(() => { ahead.current = null }, [rowsKey])
  useEffect(() => {
    if (ahead.current == null) return
    const at = ahead.current
    if (listRows.length > at || !x.listHasMore) ahead.current = null
    if (listRows.length > at) sel.select(at)
  }, [listRows, x.listHasMore]) // eslint-disable-line react-hooks/exhaustive-deps -- `sel` is the one of these rows
  const step = by => {
    const to = sel.index + by
    if (!by) ahead.current = null // no longer waiting to go on
    else if (listRows[to]) sel.select(to)
    else if (by > 0 && x.listHasMore && ahead.current == null) { ahead.current = listRows.length; s.loadMore() }
  }
  const countPast = useCallback((shown, total) => setPastCount(shown == null ? null : total ?? shown), [])
  const setDay = day => setOpts({ asOf: day || undefined })
  const showAll = () => { bus.show(id); if (opts.part) setOpts({ part: undefined }) }
  const drop = p => (p.by === id ? setOpts({ part: undefined }) : bus.show(id, p.by))
  const acts = useActs({
    chooseScreen: (spec, item, stay) => { bus.use(id); showAll(); if (past) setDay(null); x.chooseScreen(spec, item, stay) },
    day: setDay, // null: today
    openFilters: () => x.openFilters(), flag: paneProps.onFlag, watch: paneProps.onWatch, refresh: x.refresh,
    screenNow: () => ({ filters: s.filters, sort: s.sort, view: s.view, columns: s.columns, rank: s.rank, logic: s.logic }),
    // For the Create box: the open screen as it is asked of the server, and a plan put into this list. `add`: columns
    // put in front of the ones shown, where they are seen in a narrow list too. A `spec` without an `item` is a change
    // to the open screen, not another one. `part`: the only stocks of it to show (createPlan.js partOf). `rows`: how they
    // are drawn. `day`: the past day it is shown on (null: today); another screen opens on today unless it says one.
    specNow: () => [s.baseSpec, x.tableKeys || s.columns, own],
    place: ({ spec = null, item = null, columns = null, add = null, part = null, rows = null, day }) => {
      bus.use(id)
      const shown = x.tableKeys || cleanColumns(s.columns) || cleanColumns(opts.cols) || columnsForScreen(s.baseSpec, x.meta)
      const cols = add?.length ? cleanColumns([...add, ...shown]) : cleanColumns(columns)
      const drawn = rows === 'list' ? 'line' : rows || (cols && 'table')
      if (drawn) setOpts({ rows: drawn, ...(cols ? { cols } : {}) })
      if (day !== undefined || item || part) setDay(day) // a part is of today's list
      if (!spec) { if (cols) ed.setColumns(cols); return }
      showAll()
      if (part) setOpts({ part })
      const whole = cols || (!item && s.columns) ? { ...spec, columns: cols || s.columns } : spec
      if (item) x.chooseScreen(whole, { ...item, spec: whole })
      else ed.applySpec(whole)
      // Changing screens keeps the pool the list is on; a plan says its own, and one that says none means the whole market.
      for (const k of POOL_KEYS) if (!spec.filters.some(f => f.key === k)) ed.setFilter(k, null)
    },
    // A chart in the list was pressed; one typed into a chart there need not be on the list.
    pick: t => { const i = listRows.findIndex(r => r.ticker === t); if (i >= 0) sel.select(i); else { bus.use(id); setGroupSym(color, t) } },
    select: t => { const i = listRows.findIndex(r => r.ticker === t); if (i >= 0) sel.select(i) },
    step, press: i => { sel.select(i); phone.stock(listRows[i].ticker) },
    everyStock: () => (x.newOnlyOn ? listRows.map(r => r.ticker) : x.everyTicker()),
  })
  const groupsOf = groupDay(x.listed)
  const words = x.rsRowShown && selected ? setupWords(selected) : '', flag = x.rsRowShown && selected ? flagWords(selected) : ''
  const called = useMemo(() => (words ? [words, flag].filter(Boolean) : null), [words, flag]) // what this list calls the stock
  useEffect(() => {
    bus.say(id, {
      color, acts, row: selected, livePx: paneProps.livePx, liveChg: paneProps.liveChg, why: paneProps.why, theme: paneProps.theme,
      isFlagged: paneProps.isFlagged, structures: paneProps.structures, busy: pending, day: past, called, own: rulesOwn,
      index: sel.index, last: sel.index >= listRows.length - 1 && !x.listHasMore, groupDay: groupsOf,
      saved: x.saved, starters: x.starters,
      screenId: current?.id ?? null, screenName: current?.name || 'Custom screen', pinned: x.effectivePinned,
      rows: x.rows, total: x.total, current, edited: x.isEdited, filters: s.filters, loading: x.isLoading,
      spec: x.landed ? s.baseSpec : null, // the list as it is asked for, for the widgets that draw it
    })
  })
  // Behind another tab it is still a list of this board. (A phone draws one widget at a time, and only that one counts.)
  const drawnAlone = !!phone
  useEffect(() => () => (drawnAlone ? bus.drop(id) : bus.hide(id)), [bus, id, drawnAlone])

  const row = useUctHeaderSlotAlways('screenResults'), moreSlot = useContext(UctHeaderSlotContext).more, screensDoor = useRef(null), List = phone?.List || ResultList
  const openSettings = useOpenSettings()
  const count = past ? pastCount : pending ? null : x.shownTotal
  const narrowed = !past && parts.length > 0
  const whole = narrowed ? x.listed?.whole ?? null : count
  const rules = narrowed ? rulesOf(parts, s) : null
  const tableCols = useMemo(() => (x.tableKeys ? describeColumns(x.tableKeys, x.meta, x.rows) : null), [x.tableKeys, x.meta, x.rows])
  const columnsChanged = !!tableCols && JSON.stringify(current?.spec?.columns || null) !== JSON.stringify(s.columns || null)
  // Charts' lists on this board (a watchlist, a past day) answer the arrow keys anywhere on the page, and only the one
  // named here does: while this list has the keyboard, none of them moves with it.
  const ownKeys = useCallback(() => { if (!past && activeWatchlistRef) activeWatchlistRef.current = id }, [past, activeWatchlistRef, id])
  const [choosing, setChoosing] = useState(false), chooseBtn = useRef(null)
  const touch = useIsTouch(), room = useRoomBeside(row, current?.name || 'Custom screen', x.newLineSays)
  const market = useMarketNote(x.rsRow ? x.marketLine : null, x.rsMarket)
  // Chosen columns are kept by the widget and by its open screen, so they stay when another screen is opened
  // here and go with this one when it is saved.
  const setCols = keys => { ed.setColumns(keys); setOpts({ cols: keys || undefined }) }
  // A list in its own row style has these columns and the setup's words. One more makes it a table that shows all of them,
  // the new one first, where a narrow widget shows it.
  const asLine = !asTable && !asCharts && (opts.rows || 'line') === 'line'
  const asTableNow = (keys, setup) => { ed.setColumns(keys); setOpts({ rows: 'table', cols: keys, setup: setup || undefined }) }
  const pickCols = keys => (asLine ? asTableNow([...keys.filter(k => !LINE_NUMBERS.includes(k)), ...keys.filter(k => LINE_NUMBERS.includes(k))], true) : setCols(keys))
  const setSetup = on => (asLine ? asTableNow(LINE_NUMBERS, on) : setOpts({ setup: on || undefined }))
  const sortBy = (key, dir) => ed.setSort(dir ? { key, dir } : nextSort(sortOf(s), key, firstWay))
  const logos = showsIn('logos', opts), spark = showsIn('spark', opts)
  const shape = { logos, spark, place: !!x.rsRowShown?.place, setup: !!opts.setup }
  const layout = tableCols && tableLayout(tableCols, opts.widths, shape)
  const table = tableCols && {
    Row: TableRow, columns: tableCols, className: tableCss.list, style: { '--tcols': layout.cols, '--tmin': layout.min },
    head: <TableHead columns={tableCols} sort={sortShownAs(sortOf(s))} widths={opts.widths} shape={shape} onColumns={setCols} onSetup={setSetup} onChoose={() => setChoosing(true)}
      onWidths={w => setOpts({ widths: Object.keys(w).length ? w : undefined })}
      onSort={sortBy} />,
  }
  const rows = opts.rows || 'line', marks = useStockMarks()
  const list = {
    table, marks, setup: !!opts.setup, style: asLine ? lineStyle(opts.lineWidths) : undefined,
    cols: asLine && !phone ? <LineHead sort={sortShownAs(sortOf(s))} widths={opts.lineWidths} shape={shape} fact={paneProps.structures?.fact} onSort={sortBy} onWidths={w => setOpts({ lineWidths: Object.keys(w).length ? w : undefined })}
      onChoose={() => setChoosing(v => !v)} choosing={choosing} addRef={chooseBtn} /> : null,
    rows, head: false, logos, spark, group: !!opts.group, byGroup: x.byGroup, groupDay: groupsOf, seen: !!opts.seen, hints: !!opts.hints, roomy: !!opts.roomy,
  }
  // On a phone it stands in the title row, where every widget there has its own (`more`, phone/PhoneWidget.jsx).
  const menu = (
      <Menu label="More for this list" trigger={<UIcon name="more" size={moreSlot ? 18 : 15} gold={false} />} triggerClassName={`${focus.linkBtn} ${css.quiet}`} align="right" width={250} testId="results-more">
        {!past && <>
          <MenuHeading>Show as</MenuHeading>
          {SHOW_AS.map(([style, label]) => {
            const on = style === 'line' ? !asTable && !asCharts : rows === style
            return <MenuItem key={style} hint={on ? 'on' : null} onSelect={() => { if (!on) setOpts({ rows: style }) }}>{label}</MenuItem>
          })}
          <MenuDivider />
        </>}
        {openSettings && <><MenuItem onSelect={openSettings}>Rows and colors</MenuItem><MenuDivider /></>}
        {x.rsAlert && <MenuItem hint={x.rsAlert.on ? 'on' : 'off'} onSelect={async () => { let r; try { r = await x.rsAlert.set(!x.rsAlert.on) } catch { r = null } if (!r?.ok) x.say(RS_ALERT_FAILED) }}>{RS_ALERT_LABEL}</MenuItem>}
        {!past && x.liveSortEligible && <MenuItem hint={x.liveSortOn ? 'on' : 'off'} onSelect={() => x.setLiveSortOn(v => !v)}>Re-sort by live price</MenuItem>}
        {!past && <MenuItem onSelect={x.exportCsv}>Export CSV</MenuItem>}
        {!past && x.serverExport && <MenuItem onSelect={() => x.serverExportAs('xlsx')}>Export Excel</MenuItem>}
        {phone && <><MenuDivider /><MenuItem onSelect={() => phone.widget(id)}>Move, copy or remove</MenuItem></>}
      </Menu>
  )
  // A live screen has no count to show until the overnight build; the data note under the list says so, and the name keeps its room.
  const counts = !past && x.listShowing && x.newLineShows && !x.newWaits && (!narrowed || x.newOnlyOn)
  const beside = counts && !!row && room && !touch && !phone
  // With no room beside the name they stand under the list, where they never push the controls onto a second line. A list
  // that asks "Why isn't a stock here?" there, the charts, and a finger keep them among the controls.
  const under = counts && !beside && !touch && !phone && !asCharts && !x.rsRow?.list
  const among = counts && !beside && !under
  const head = (
    <div className={css.head} data-beside={beside ? '' : undefined} style={inkStyle(opts.settings)}>
      <ScreenMenu apiRef={screensDoor} landing={!x.landed} pool={x.pool} currentName={current?.name} currentId={current?.id} isEdited={x.isEdited}
        count={whole} countPending={!past && whole == null && pending && !x.error} starters={x.starters} saved={x.saved} pinned={x.effectivePinned} onTogglePin={x.togglePin}
        onApply={acts.chooseScreen}
        onSaveChanges={current?.kind === 'saved' && (x.isEdited || columnsChanged) ? x.saveChanges : null}
        onSaveAsNew={x.savedLoaded && !x.savedError ? x.saveAsScreen : null}
        onRename={current?.kind === 'saved' ? x.rename : null}
        onNewScreen={() => { showAll(); ed.clearFilters(); ed.setLogic(null); x.setCurrent(null); x.openFilters() }}
        myScans={x.myScans} onUseScan={x.applyScanFilter} meta={x.meta} />
    </div>
  )
  const bar = (
    <div className={css.bar} data-table={tableCols ? '' : undefined}>
      <button type="button" className={`${focus.linkBtn} ${css.filters}`} data-guide="screener.filters" onClick={() => x.openFilters()}>
        Filters{x.filterCount > 0 && <span className={css.n}>{x.filterCount}</span>}
      </button>
      {(earliest || past) && <span className={css.day} data-past={past ? '' : undefined}><AsOfPicker value={past} onChange={setDay} earliest={earliest || undefined} /></span>}
      {x.listShowing && x.sortMenu}
      {(tableCols || (asLine && !phone)) && !past && <ColumnChooser keys={x.tableKeys || LINE_NUMBERS} own={x.tableOwn} meta={x.meta} failed={!!x.metaError} open={choosing} setOpen={setChoosing} onChange={pickCols}
        btn={chooseBtn} drawn={!!tableCols} setup={asLine || !!opts.setup} onSetup={setSetup} />}
      {x.rsControls.length > 0 && <ControlMenus controls={x.rsControls} filters={s.filters} sort={s.sort} rank={s.rank} onChoose={x.chooseOption} onReset={x.resetControls} lastClass={among ? css.beforeCounts : ''} />}
      {among && x.newLine}
      <span className={css.ends}>
      {main && <FlaggedActions />}
      <SaveMenu triggerClassName={`${focus.linkBtn} ${css.quiet}`} canSaveScreen={x.savedLoaded && !x.savedError} canFrozenList={!past && x.doors.promote && x.hasResult && !pending && x.total > 0}
        canAlert={x.doors.alert} canNotebook={!past && x.hasResult && !pending} count={count} hasResult={x.hasResult}
        onSaveScreen={x.saveAsScreen} onFrozenList={x.frozenList} onAlert={x.standingAlert} onNotebook={x.toNotebook} />
      {!moreSlot && menu}
      </span>
    </div>
  )
  const receipt = <>
    {market.small && main && !past && <button type="button" className={css.market} aria-label="Market note" title={x.marketLine.text} onClick={market.open}><UIcon name="warning" size={13} gold={false} /></button>}
    <DataReceipt snapshotDate={x.listed?.snapshot_date} live={x.listed?.snapshot?.live} premarket={x.listed?.snapshot?.premarket} coverage={x.listed?.coverage}
      notes={[x.newWaits && 'New and dropped names are counted after the overnight build.', x.rsAsOf && `${x.rsAsOf}.`, x.rsShare && `${x.rsShare}.`, checked.run.unsure, ...x.drops].filter(Boolean)} />
  </>
  let body
  if (past) {
    body = (
      <Suspense fallback={<ListSkeleton />}>
        <PastDay id={id} color={color} day={past} name={current?.name || 'Custom screen'} spec={s.baseSpec} sort={s.sort} metaFilters={x.meta?.filters} earliest={earliest}
          settings={opts.settings || null} logos={logos} onDay={setDay} onCount={countPast} onUse={() => bus.use(id)} onPress={phone?.stock} />
      </Suspense>
    )
  } else if (x.error) {
    // The list is unmounted on a scan error, as on the page: mounted, it would ask for more in a loop.
    body = <ErrorState message={scanErrorText(x.error)} report={scanErrorReportable(x.error)} onRetry={() => x.setRetryNonce(n => n + 1)} />
  } else if (!x.result) {
    body = <ListSkeleton />
  } else if (checked.unread) {
    body = <div className={css.empty}><OwnProgress run={checked.run} /></div>
  } else if (x.total === 0 && narrowed) {
    body = <NoneLeft parts={parts} onAll={showAll} />
  } else if (x.total === 0) {
    const empty = x.rsWaiting || x.rsEmpty
    body = empty ? <RsEmptyState text={empty.text} actions={x.rsWaiting ? undefined : x.rsEmptyActions} pending={pending} />
      : <EmptyState filterCount={x.filterCount} lastChange={x.lastChange} onUndo={x.undoLast} onOpenFilters={() => x.openFilters()} pending={pending}
        spec={x.answered.shown?.baseSpec || null} meta={x.meta} coverage={x.listed?.coverage || null}
        onRemoveFilter={(k, left = null) => ed.setFilter(k, left)} onRemoveLogic={() => ed.setLogic(null)} />
  } else if (asCharts) {
    body = (
      <Suspense fallback={<ListSkeleton />}>
        <ScreenerChartGrid phone={!!phone} rows={listRows} total={x.newOnlyOn ? listRows.length : x.shownTotal} hasMore={x.listHasMore} onLoadMore={s.loadMore} resetKey={rowsKey}
          own={{ layout: opts.grid, onLayout: grid => setOpts({ grid: grid || undefined }), to: linked, onPick: acts.pick, keys: main && !copy, end: receipt }} />
      </Suspense>
    )
  } else {
    body = (
      <List idBase={`list-${id.replace(/[^A-Za-z0-9_-]/g, '-')}`} rows={listRows} index={sel.index} onSelect={phone ? acts.press : sel.select} onKeyDown={x.onListKeyDown} livePrices={x.prices} radar={x.radar}
        sortLabel={x.sortLabel} total={x.newOnlyOn ? listRows.length : x.shownTotal} hasMore={x.listHasMore} onLoadMore={s.loadMore} isLoading={x.isLoading}
        showCompany={!!opts.company} pending={pending} structures={x.structures} newSet={x.newSet} rsRow={x.rsRowShown} themes={x.rsRow ? x.themeData : null}
        board={list} title={current?.name || 'Custom screen'} rowPointer={rowPointer}
        headBelow={<>
          {under && <span className={css.under}>{x.newLine}</span>}
          {x.rsRow?.list && (
            <WhyNotHere screenKey={rowsKey} filters={x.shown.filters} logic={x.shown.logic} rank={x.shown.rank}
              filterList={x.shown.baseSpec?.filters || s.baseSpec.filters} metaFilters={x.meta?.filters}
              rows={x.rows} listRows={listRows} hasMore={x.hasMore} onFound={sel.select} steady={x.rsSteady} />
          )}
          <span className={css.spacer} />
          {receipt}
        </>} />
    )
  }
  const widget = (
    <FloatMenusContext.Provider value={true}>
      <div ref={pageRef} className={css.results} style={lookStyle(opts.settings)} data-testid={`results-${id}`} data-lead={lead ? '' : undefined}
        onKeyDownCapture={x.markTouched} onPointerDownCapture={x.markTouched} onFocusCapture={ownKeys} onWheelCapture={x.markTouched}>
        {row ? createPortal(beside ? <>{head}<div className={css.counts} style={inkStyle(opts.settings)} data-close={room === 'close' ? '' : undefined}>{x.newLine}</div></> : head, row) : head}
        {moreSlot && createPortal(menu, moreSlot)}
        {bar}
        {narrowed && <PartsLine parts={parts} shown={count} whole={whole} onDrop={drop} onAll={showAll}
          onKeep={rules && (() => { rules.forEach(r => ed.setFilter(r.key, r.spec)); showAll() })} />}
        {market.full && main && !past && <div className={css.note}><RsMarketLine text={x.marketLine.text} state={x.marketLine.state} onHide={market.done} hide="Got it" /></div>}
        {x.metaError && !x.meta && (
          <div className={css.note} role="alert"><span>Filters couldn&apos;t be loaded.</span><button type="button" className={focus.btn} onClick={x.retryMeta}>Retry</button></div>
        )}
        {!checked.unread && checked.run.known && !checked.run.done && <div className={css.note}><OwnProgress run={checked.run} what="Checking the newest close:" /></div>}
        {x.total === 0 && x.result && !past && checked.run.unsure && <div className={css.note}>{checked.run.unsure}</div>}
        <StockMenu className={css.body} off={!!phone}>{body}</StockMenu>
      </div>
      <Overlays x={x} from={pageRef} />
    </FloatMenusContext.Provider>
  )
  return !phone ? widget : (
    <phone.Hub rows={past ? NO_ROWS : listRows} rowsKey={rowsKey} index={sel.index} onSelect={sel.select} filters={x.shown.filters} prices={x.prices} hasMore={x.listHasMore} onLoadMore={s.loadMore}
      busy={pending} onScreens={() => { phone.show(id); requestAnimationFrame(() => screensDoor.current?.open()) }}>{widget}</phone.Hub>
  )
}

// What opens over the page: outside the widget's frame, which would clip it.
function Overlays({ x, from }) {
  const { s, ed, toast, watch } = x
  const [body, setBody] = useState(null) // the window this widget is in: its own when popped out
  // eslint-disable-next-line react-hooks/set-state-in-effect -- known only once the widget is in a document
  useEffect(() => { setBody(from.current?.ownerDocument.body || document.body) }, [from])
  if (!body) return null
  return createPortal(
    <FloatMenusContext.Provider value={false}>
      <FiltersDrawer open={x.filtersOpen} onClose={() => x.setFiltersOpen(false)} meta={x.meta} metaError={x.metaError} onRetry={x.retryMeta} filters={s.filters} logic={s.logic}
        onSetFilter={ed.setFilter} onClear={() => { ed.clearFilters(); ed.setLogic(null) }} onSetLogic={ed.setLogic}
        count={capToTopN(x.count, s.baseSpec)} countLoading={x.countLoading} countError={x.countError} lists={x.lists} />
      {x.nameDialog}
      {toast && (
        <div className={focus.toast} role="status" aria-live="polite" data-testid="focus-toast"
          onMouseEnter={x.holdToast} onMouseLeave={x.armToast} onFocus={x.holdToast} onBlur={x.armToast}>
          <span>{toast.msg}</span>
          {toast.changeList && watch.lists.length > 1 && (
            <Menu label="Change list" trigger="Change list" triggerClassName={focus.toastBtn} align="right" width={220}>
              <MenuHeading>W adds to</MenuHeading>
              {watch.lists.map(l => <MenuItem key={l.id} onSelect={() => x.pickList(l)} hint={String(l.id) === String(watch.target?.id) ? 'now' : undefined}>{l.name}</MenuItem>)}
            </Menu>
          )}
        </div>
      )}
    </FloatMenusContext.Provider>, body)
}
