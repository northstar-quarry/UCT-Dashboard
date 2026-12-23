// The Screener as boards of widgets, on the Charts page's frame, grid, menus and look (dark behind
// `screener_workspace_enabled`). This page is the shell: the top bar, the open board, what is popped
// out or floating, and the wiring its widgets share. boardModel.js holds the boards' rules,
// useScreenerWorkspace.js their saving, screenBus.js what the lists tell the widgets beside them.
import { Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import lazy from '../../../utils/lazyWithRetry'
import { AgentDockButton } from '../../../agent/AgentProvider'
import { useScreenerAgentHost } from '../../../agent/hosts/usePageAgentHosts'
import useFollowMainChart from '../../../components/chart/pane/useFollowMainChart'
import Sheet from '../../../components/mobile/Sheet'
import { SkeletonTable } from '../../../components/Skeleton'
import UIcon from '../../../components/ui/UIcon'
import useDoorParam from '../../../hooks/useDoorParam'
import usePreferences from '../../../hooks/usePreferences'
import useDrillWorkspace from '../../breadth/drill/drillWorkspace'
import { HostWidgetsContext } from '../../charts/hostWidgets'
import PopoutShell from '../../charts/popout/PopoutShell'
import PopoutWindow from '../../charts/popout/PopoutWindow'
import ReplayPanel from '../../charts/ReplayPanel'
import { chartTypeCanvasEntry, widgetOwnChrome } from '../../charts/widgetChrome'
import { addWidgetTab, patchWidgetTabOpts, resolveActiveTab, setActiveWidgetTab } from '../../charts/widgetTabs'
import { WorkspaceContext } from '../../charts/WorkspaceContext'
import WorkspaceShotButton from '../../charts/WorkspaceShotButton'
import WidgetHost from '../../charts/WidgetHost'
import WidgetPlace from './WidgetPlace'
import { WidgetDockContext } from '../../charts/density/widgetDock'
import { WidgetLookContext } from '../../charts/density/WidgetSettingsSection'
import '../../charts/density/boardDensity.css'
import styles from '../../charts/ChartsWorkspace.module.css'
import { SAVED_SCREEN_PARAM } from '../shell/useScreenSpec'
import useDescribe from '../focus/useDescribe'
import '../focus/FocusMenus.module.css'
import { backFromBuilder, clearArrivalFromAddress, handToBuilder, readArrival, savedScreen } from './arrival'
import { themeAllChartWidgets } from '../../../components/chart/chartThemes'
import { boardColors, dress, undress, withValues } from './boardColors'
import BoardTabs from './BoardTabs'
import { MAX_TABS, MAX_WIDGETS, inOrder, roomBeside, roomFor } from './boardModel'
import { createPlan } from './createApi'
import { screenItem } from './createPlan'
import useBoardLook from './boardLook'
import { presetsFor } from './presets'
import { createScanBatcher } from './scanBatch'
import { ScreenerBoardContext, WAITING, createScreenBus, readOnlyBus, useBus, useScreenerBoard } from './screenBus'
import ScreenerBoard, { BoardWidget } from './ScreenerBoard'
import { SCREENER_HOST } from './screenerWidgets'
import useActs from './useActs'
import { createAsker } from './analysis/askAbout'
import { fieldsWanted } from './analysis/asks'
import useChartTools from './useChartTools'
import useKeptSymbols, { SYMBOLS } from './useKeptSymbols'
import useReplay from './useReplay'
import useScreenerWorkspace from './useScreenerWorkspace'
import { AddWidgetMenu, LayoutsMenu, ToolsMenu } from './WorkspaceMenus'
import { RESULTS, TYPES, typeMeta, typeName } from './widgetTypes'
import css from './Workspace.module.css'

const WidgetSettingsWindow = lazy(() => import('../../charts/density/WidgetSettingsWindow'))
const MethodologyPanel = lazy(() => import('../../../components/screener/MethodologyPanel'))
const StructureProvenance = lazy(() => import('../../../components/screener/StructureProvenance'))
const ScannerShell = lazy(() => import('../shell/ScannerShell'))
const CreatePanel = lazy(() => import('./CreatePanel'))
const FormulaDoor = lazy(() => import('./FormulaDoor'))
const ChartTools = lazy(() => import('./ChartTools'))
const SHOT_EXCLUDE = [styles.rzHandle, styles.rzPlaceholder]
const NO_CHROME = Object.freeze({})
const NO_ROOM = 'There is no room left on this board for that widget. Close or shrink one first.'
const LINK_GONE = 'That shared screen could not be opened. It may have been removed.'
const LINK_UNREAD = 'That shared screen could not be opened just now. Reload the page to try again.'
const WINDOW_BLOCKED = 'Your browser blocked the pop-out window. Allow pop-ups for this site, then try again.'
const RANKABLE = 5000 // the most stocks a list hands over at once (exportCsv.js)
const WINDOWS = 'windows' // the setting that holds the widgets in windows of their own
const UNSAVED = {
  'too-big': 'These boards are too big to save. Remove a widget or a board.',
  unread: 'Your boards could not be read, so changes here are not saved.',
}

// Every list on a board in reading order (a tab counts where its widget sits), the colours that have a chart in front
// (what decides who leads, and whose next stocks are fetched ahead), and every widget there is.
function arrangementOf(widgets) {
  const lists = [], charts = [], all = []
  for (const w of inOrder(widgets)) {
    if (w.type === RESULTS) lists.push(w.id)
    all.push(w.id, ...(w.wtabs || []).map(t => `${w.id}:${t.id}`))
    for (const t of w.wtabs || []) if (t.type === RESULTS) lists.push(`${w.id}:${t.id}`)
    const front = resolveActiveTab(w)
    if (front.type === 'chart') charts.push(front.color)
  }
  return { lists, charts, all }
}

// A widget as the settings window draws it, beside the options it is being set with. It is a second copy of one
// on the board, so it reads what that one reads and changes nothing: not the list's place on the bus, not
// the colour's stock, not the kept screen.
const nothing = () => {}
function Preview({ widget }) {
  const live = useContext(WorkspaceContext), board = useScreenerBoard()
  const quiet = useMemo(() => withValues(live, { setGroupSym: nothing }), [live])
  const ofBoard = useMemo(() => ({ ...board, copy: true, bus: readOnlyBus(board.bus), places: { get: id => board.places.get(id), set: nothing }, visitFor: nothing, onKept: nothing, addResults: nothing }), [board])
  return (
    <WorkspaceContext.Provider value={quiet}>
      <ScreenerBoardContext.Provider value={ofBoard}>
        <WidgetHost widget={widget} merged={false} uctFrame preview onRemove={nothing} onColorChange={nothing} onReplaceWidget={nothing} onOptsChange={nothing} />
      </ScreenerBoardContext.Provider>
    </WorkspaceContext.Provider>
  )
}

// What UCT Agent may read here, and the door it opens a saved screen through: the list in use.
function AgentBridge({ bus }) {
  const v = useBus(bus, b => b.get(b.main()))
  useScreenerAgentHost({
    rows: v?.rows || [], total: v?.total ?? 0, current: v?.current || null, edited: !!v?.edited, filters: Object.keys(v?.filters || {}),
    loading: v ? !!v.loading : true, saved: v?.saved || [], starters: v?.starters || [], applyScreen: v?.acts.chooseScreen, quickChoices: true, refresh: v?.acts.refresh,
  })
  return null
}

export default function ScreenerWorkspace({ modeTabs = null, tier = null }) {
  const [workspace, api] = useScreenerWorkspace(tier)
  const { board, boards, settings, save, waiting } = workspace
  const { prefs } = usePreferences()
  const chartsTheme = prefs?.charts_theme || 'default'
  const merged = settings.merged === true
  const setTheme = useCallback(theme => api.setSetting('theme', theme ? { id: theme.id, name: theme.name } : undefined), [api])
  const { density, attrs, gap, look } = useBoardLook(merged, settings.theme, setTheme)

  // Every chart here draws the member's own /charts chart, and an edit to its settings goes there.
  const { mainSettings, withMain, splitOpts } = useFollowMainChart()
  // Every other widget wears the board's colours: that chart's, unless the member chose otherwise.
  const colors = useMemo(() => boardColors(settings, mainSettings || prefs?.chart_settings), [settings, mainSettings, prefs?.chart_settings])
  const widgets = useMemo(() => dress(board.widgets.map(w => (w.type === 'chart' ? withMain(w) : w)), colors), [board.widgets, withMain, colors])
  const widgetCanvasById = useMemo(() => Object.fromEntries(widgets.map(w => [w.id, widgetOwnChrome(w, chartsTheme)]).filter(([, c]) => c)), [widgets, chartsTheme])
  const widgetCanvasByType = useMemo(() => ({ ...NO_CHROME, chart: chartTypeCanvasEntry(prefs?.chart_settings, chartsTheme) }), [prefs?.chart_settings, chartsTheme])
  const drill = useDrillWorkspace({ chartsTheme, widgetCanvasByType, widgetCanvasById })
  const matching = settings.match !== false
  const replayDoor = useRef(null)
  const doors = useActs({
    floatNewWidget: type => addWidget(type),
    // Main charts share the look of the /charts chart, so one of them writes it for all; a chart in a tab has its own.
    applyThemeToAllCharts: theme => themeAllChartWidgets(widgets, theme, mainSettings).widgets.forEach((w, i) => { if (w !== widgets[i]) acts.onReplace(w.id, w) }),
  })
  const openReplay = useCallback(() => replayDoor.current(), [])
  const replay = useReplay(openReplay)
  const [bus] = useState(createScreenBus)
  const [note, setNote] = useState(null)
  const tools = useChartTools({
    replay, needChart: () => needChart(), setTf: tf => setTf(tf), say: setNote,
    listOf: id => { const list = bus.get(id); return list && { name: list.screenName, stocks: list.acts.everyStock } },
  })
  const live = useMemo(() => withValues(drill, {
    ...doors, ...replay.values, ...tools.values, matchChart: { on: matching, chartId: null }, setMatchChart: on => api.setSetting('match', on ? undefined : false),
  }), [drill, doors, replay.values, tools.values, matching, api])

  // ── what the widgets share ──
  const [ask] = useState(() => createScanBatcher())
  const [askAbout] = useState(() => createAsker())
  const wants = JSON.stringify(fieldsWanted(board.widgets)) // as text, so a widget moved is not a change
  const wanted = useMemo(() => JSON.parse(wants), [wants])
  const [places] = useState(() => new Map()) // list -> the stock it stands on, for when it is drawn again
  useEffect(() => { const a = arrangementOf(board.widgets); bus.arrange(a.lists, a.charts, a.all) }, [bus, board.widgets])
  const [arrival, setArrival] = useState(() => readArrival())
  const wait = arrival?.wait
  useEffect(() => {
    if (!wait) return undefined
    let here = true
    wait().then(got => {
      if (!here) return
      setArrival(got)
      if (!got) { clearArrivalFromAddress(); setNote(LINK_GONE) }
    }, () => { if (here) { setArrival(null); setNote(LINK_UNREAD) } }) // the link stays in the address
    return () => { here = false }
  }, [wait])
  const mainList = arrangementOf(board.widgets).lists[0] || null
  const keepSymbols = useCallback(kept => api.setSetting(SYMBOLS, kept), [api])
  useKeptSymbols({ store: drill.groupSymsStore, setGroupSym: drill.setGroupSym, bus, boards, board, saved: settings[SYMBOLS], waiting, keep: keepSymbols })
  // A widget added joins the list in use, so it is about the stock being looked at.
  const colorInUse = () => bus.get(bus.main())?.color
  const newResults = (color, opts = null) => ({ color: /^[A-H]$/.test(color) ? color : 'A', opts: { rows: 'line', nth: arrangementOf(board.widgets).lists.length, ...(opts || {}) } })
  const shared = useActs({
    onKept: id => { if (arrival && id === mainList) { setArrival(null); clearArrivalFromAddress() } },
    // `part`: the only part of the new list to show (screenBus.js).
    addResults: (color, opts = null, part = null) => { put(RESULTS, newResults(color, opts)); joinPart.current = part },
  })
  // Read while a widget draws, so it is this render's answer and never the one before (the others are called later).
  const visitFor = useCallback(id => (arrival && id === mainList ? (arrival.wait ? WAITING : arrival) : null), [arrival, mainList])
  const ofBoard = useMemo(() => ({ bus, ask, askAbout, wanted, places, visitFor, ...shared }), [bus, ask, askAbout, wanted, places, visitFor, shared])
  const pickBoard = useCallback(id => { setArrival(a => (a ? null : a)); clearArrivalFromAddress(); api.pickBoard(id) }, [api])
  const openScreen = (spec, item) => {
    const list = bus.get(bus.main())
    if (list) list.acts.chooseScreen(spec, item)
    else shared.addResults('A', { spec, screen: { ...item, spec } })
  }
  useDoorParam(SAVED_SCREEN_PARAM, id => {
    savedScreen(id).then(rec => openScreen(rec.spec, { id: rec.id, name: rec.name, kind: 'saved', spec: rec.spec }))
      .catch(err => console.warn('[screener] savedScreen door:', err?.message || err))
  }, { ready: !waiting })

  // ── widgets in a window of their own. This visit only; closing the window puts the widget back in
  //    its place. (Charts' Float button is switched off there, so there is none here.) ──
  const [away, setAway] = useState([]) // ids
  // Which ones are kept, so a reload (which closes every window) can offer them again.
  const keepAway = useCallback(ids => { setAway(ids); api.setSetting(WINDOWS, ids.length ? ids : undefined) }, [api])
  const awayNow = useRef(away)
  useEffect(() => { awayNow.current = away })
  const back = useCallback(id => { if (awayNow.current.includes(id)) keepAway(awayNow.current = awayNow.current.filter(x => x !== id)) }, [keepAway])
  const wereAway = away.length || !Array.isArray(settings[WINDOWS]) ? [] : board.widgets.filter(w => settings[WINDOWS].includes(w.id))
  const placed = widgets.filter(w => !away.includes(w.id))
  const stored = id => board.widgets.find(w => w.id === id)
  const acts = useActs({
    onRemove: id => { back(id); api.removeWidget(id) },
    onColor: (id, color) => api.setWidget(id, { color }),
    onOpts: (id, opts) => { const w = stored(id); if (w) api.setOpts(id, w.type === 'chart' ? splitOpts(opts) : undress(w, { ...w, opts }, colors).opts) },
    onReplace: (id, next) => { if (next) api.replaceWidget(id, undress(stored(id), next.type === 'chart' ? { ...next, opts: splitOpts(next.opts) } : next, colors)) },
    onPopOut: id => { setNote(null); if (!awayNow.current.includes(id)) keepAway(awayNow.current = [...awayNow.current, id]) },
  })

  // ── Widget settings: the Charts page's own window ──
  const [page, setPage] = useState(null)
  const [slotEl, setSlotEl] = useState(null)
  const panelReset = useRef(null)
  const dockedId = page?.startsWith('w:') ? page.slice(2).split('~')[0] : null
  const dock = useMemo(() => ({
    open: id => setPage(id ? `w:${id}` : null), dockedId, slotEl,
    setPanelReset: fn => { panelReset.current = fn },
  }), [dockedId, slotEl, setPage])
  const optsFor = (key, opts) => {
    const [id, tabId] = String(key).split('~')
    if (!tabId) { acts.onOpts(id, opts); return }
    const w = widgets.find(x => x.id === id)
    if (w) acts.onReplace(id, patchWidgetTabOpts(w, tabId, opts))
  }
  const showTab = useCallback((id, index) => { const w = board.widgets.find(x => x.id === id); if (w) api.replaceWidget(id, setActiveWidgetTab(w, index)) }, [api, board.widgets])

  const [naming, setNaming] = useState(null) // the board whose name is being typed in its tab: { id, text }
  const nameBoard = id => setNaming({ id, text: boards.find(b => b.id === id)?.name || '' })
  const newBoard = () => { const made = api.addBoard('New board'); if (made) setNaming({ id: made.id, text: made.name }) }
  const [adding, setAdding] = useState(false)
  const [sheet, setSheet] = useState(null) // 'methodology' | 'library'
  // The scan builder is the older page, for what only it has. It opens on the screen in use, through the
  // address, and a different screen it comes back with opens in the first Results widget.
  const [builder, setBuilder] = useState(null) // { sent }
  const builderApi = useRef(null)
  const closeBuilder = () => {
    builderApi.current?.flush() // a change made in the last moment is not in the address yet
    setArrival(backFromBuilder(builder.sent))
    setBuilder(null)
  }
  const [body, setBody] = useState(null)
  // From the Add widget menu. One that others must give up room for is shown first (AddGhost.jsx).
  const [pending, setPending] = useState(null) // { board, type, name, commit, place, mutations }
  const [refused, setRefused] = useState(null) // the widgets it was refused beside: any change to them takes the words away
  const fits = type => board.widgets.length < MAX_WIDGETS && !!roomFor(board.widgets, type, TYPES)
  // A list just added is the list in use: its first stock goes on the chart, and the next sentence is about it.
  const before = useRef(null), joinPart = useRef(null)
  const put = (type, extra, chosen) => { joinPart.current = null; before.current = type === RESULTS ? new Set(board.widgets.map(w => w.id)) : null; api.addWidget(type, extra, chosen) }
  useEffect(() => {
    const made = before.current && board.widgets.find(w => w.type === RESULTS && !before.current.has(w.id))
    if (!made) return
    before.current = null
    bus.use(made.id)
    if (joinPart.current) bus.show(made.id, joinPart.current.by, joinPart.current)
  }, [bus, board.widgets])
  const addWidget = (type, opts = null) => seat(type, type === RESULTS ? newResults(colorInUse(), opts) : { color: colorInUse(), ...(opts ? { opts } : {}) })
  const seat = (type, extra, commit = chosen => put(type, extra, chosen)) => {
    let room = roomFor(board.widgets, type, TYPES)
    if (type === 'periodsort' && !(room && !room.resize.length)) room = roomBeside(board.widgets, type, TYPES) || room
    setNote(null)
    setRefused(room ? null : board.widgets)
    if (!room) return false
    if (room.resize.length) { setPending({ board: board.id, type, name: extra?.opts?.screen?.name, commit, place: room.box, mutations: room.resize }); return false }
    commit()
    return true
  }
  // The chart tools need a chart: with none in front on the board, one is added. False while the member is still asked
  // where it goes, or when there is no room (which is said).
  const needChart = () => arrangementOf(board.widgets).charts.length > 0 || addWidget('chart')
  useEffect(() => { replayDoor.current = () => { if (needChart()) replay.setAsking(true) } })
  const setTf = tf => {
    const at = o => ({ ...(o || {}), tf })
    for (const w of widgets) {
      const next = { ...w, ...(w.type === 'chart' ? { opts: at(w.opts) } : {}), ...(w.wtabs?.some(t => t?.type === 'chart') ? { wtabs: w.wtabs.map(t => (t?.type === 'chart' ? { ...t, opts: at(t.opts) } : t)) } : {}) }
      if (next.opts !== w.opts || next.wtabs !== w.wtabs) acts.onReplace(w.id, next)
    }
  }
  const startReplay = (day, tf) => { replay.start(day); setTf(tf) }
  const placePending = () => { pending.commit({ box: pending.place, resize: pending.mutations }); setPending(null) }

  // ── the end of a widget's settings page: where it sits ──
  const keepStock = (from, to) => { if (to) places.set(to, places.get(from)) }
  const nameOf = w => (w.type === RESULTS && bus.get(w.id)?.screenName) || typeName(w.type)
  const placeOf = ({ slotId, tabId }) => {
    const slot = stored(slotId)
    const tab = tabId && tabId !== '__main__' ? tabId : null
    const w = slot && (tab ? slot.wtabs?.find(t => t.id === tab) : slot)
    if (!w) return null
    const from = tab ? `${slotId}:${tab}` : slotId
    return (
      <WidgetPlace tab={!!tab} hosts={board.widgets.filter(h => h.id !== slotId).map(h => [h.id, nameOf(h)])}
        onDuplicate={() => { setPage(null); seat(w.type, { color: w.color, ...(w.opts ? { opts: w.opts } : {}) }) }}
        onInto={into => { keepStock(from, api.tabInto(slotId, into)); setPage(`w:${into}`) }}
        onOut={() => { setPage(null); seat(w.type, null, chosen => keepStock(from, api.untab(slotId, tab, chosen))) }} />
    )
  }
  const refusal = refused === board.widgets ? NO_ROOM : null

  // ── Create: plain words to a plan, and from the plan to the board (CreatePanel.jsx) ──
  const door = useDescribe(!waiting, createPlan)
  const [creating, setCreating] = useState(null) // null: not opened yet; the panel keeps its plan while it is closed
  const [formula, setFormula] = useState(null) // the words the formula builder opens with
  const openScan = scan => {
    if (!scan) { setNote('Your formula is saved. It has no yes or no for each stock, so there is no list to open.'); return }
    const spec = { filters: [{ key: 'scan', op: 'in', value: scan.hash, label: scan.name }] }
    addWidget(RESULTS, { spec, screen: { ...screenItem(scan.name), spec } })
  }

  if (builder) {
    return (
      <div className={`${styles.workspace} ${css.page}`} data-testid="screener-builder">
        <header className={styles.workspaceHeader}>
          <button type="button" className={styles.tbSoft} onClick={closeBuilder}><UIcon name="chevronLeft" size={13} gold={false} />Back to my boards</button>
        </header>
        <div className={css.builder}><Suspense fallback={<SkeletonTable rows={12} cols={6} />}><ScannerShell apiRef={builderApi} /></Suspense></div>
      </div>
    )
  }

  return (
    <HostWidgetsContext.Provider value={SCREENER_HOST}>
      <WorkspaceContext.Provider value={live}>
        <WidgetLookContext.Provider value={look}>
          <WidgetDockContext.Provider value={dock}>
            <ScreenerBoardContext.Provider value={ofBoard}>
              <div className={`${styles.workspace} ${css.page}`} data-testid="screener-workspace" data-charts-theme={chartsTheme} {...attrs}>
                <h1 className="sr-only">Screener</h1>
                <header className={styles.workspaceHeader}>
                  {modeTabs && <div className={css.modes}>{modeTabs}</div>}
                  <BoardTabs boards={boards} openId={board.id} api={api} onPick={pickBoard} naming={naming} setNaming={setNaming} onNew={newBoard} />
                  <LayoutsMenu workspace={workspace} api={api} presets={presetsFor(tier)} onPick={pickBoard} onRename={nameBoard} onNew={newBoard} />
                  <span className={styles.tbSep} aria-hidden="true" />
                  <AddWidgetMenu widgets={board.widgets} onAdd={type => addWidget(type)} open={adding} setOpen={setAdding} />
                  {door.available && <button type="button" className={styles.tbSoft} aria-haspopup="dialog" aria-expanded={!!creating} data-guide="screener.create" title="Describe a list, a column or a widget in your own words" onClick={() => setCreating(true)}><UIcon name="sparkle" size={13} gold={false} />Create</button>}
                  <button type="button" className={styles.tbSoft} aria-haspopup="dialog" aria-expanded={!!page} aria-label="Widget settings" title="Widget settings" onClick={() => setPage(p => (p ? null : 'looks'))}><UIcon name="sliders" size={13} gold={false} /><span className={css.wideOnly}>Widget settings</span></button>
                  <ToolsMenu items={[
                    ['screener', 'Scan builder', () => setBuilder({ sent: handToBuilder(bus.get(bus.main())?.acts.screenNow()) })],
                    ['book', 'Methodology', () => setSheet('methodology')],
                    ['library', 'Structure library', () => setSheet('library')],
                    ['sliders', 'Custom-Period Sort', tools.arm, tools.arming],
                    ['graph', 'Compare Symbols', () => tools.compare(), !!tools.comparing],
                    ['play', 'Replay Mode', openReplay, !!replay.cutoff],
                  ]} />
                  <span className={styles.tbSpacer} data-save-failed={save === 'failed' || undefined}>{(save === 'failed' || UNSAVED[save] || refusal || note || wereAway.length > 0) && (
                    <span className={`${styles.tbStateSeat} ${css.said}`} role="status">
                      {save === 'failed' ? <button type="button" className={styles.tbStateSave} onClick={api.saveNow}>Couldn’t save — retry</button> : UNSAVED[save] || refusal || note || <>
                        {wereAway.length > 1 ? `${wereAway.length} widgets were` : `${nameOf(wereAway[0])} was`} in {wereAway.length > 1 ? 'windows' : 'a window'} of {wereAway.length > 1 ? 'their' : 'its'} own.
                        <button type="button" className={styles.tbStateSave} onClick={() => wereAway.forEach(w => acts.onPopOut(w.id))}>Open again</button>
                        <button type="button" className={styles.tbStateSave} onClick={() => api.setSetting(WINDOWS, undefined)}>Keep here</button>
                      </>}
                    </span>
                  )}</span>
                  <WorkspaceShotButton getBoard={() => body} layoutName={board.name} excludeClasses={SHOT_EXCLUDE} />
                  <button type="button" className={styles.tbIcon} aria-pressed={merged} aria-label={merged ? 'Unmerge Widgets' : 'Merge Widgets'}
                    title={merged ? 'Unmerge widgets: unlock the board and restore widget borders' : 'Merge widgets: lock the board in place, remove all borders, and blend every widget together'}
                    onClick={() => api.setSetting('merged', merged ? undefined : true)}><UIcon name="columns" size={16} gold={false} /></button>
                  <AgentDockButton className={styles.tbSoft} />
                </header>
                <div className={styles.workspaceRow}>
                  <div className={styles.workspaceMainCol}>
                    <main ref={setBody} className={`${styles.workspaceBody} ${merged ? styles.workspaceBodyMerged : ''}`}>
                      {waiting ? <div className={css.waiting}><SkeletonTable rows={12} cols={6} /></div>
                        : body && <ScreenerBoard key={board.id} widgets={placed} api={api} acts={acts} gap={gap} merged={merged} body={body} onAdd={() => setAdding(true)}
                          pending={pending?.board === board.id ? pending : null} setPending={setPending} onPlace={placePending} />}
                    </main>
                  </div>
                </div>
                {!waiting && widgets.filter(w => away.includes(w.id)).map(w => (
                  <PopoutWindow key={w.id} title={`UCT — ${typeName(w.type)}`} width={900} height={700} onClose={() => back(w.id)} onBlocked={() => { back(w.id); setNote(WINDOW_BLOCKED) }}>
                    <PopoutShell theme={chartsTheme}><BoardWidget widget={w} acts={acts} merged={false} /></PopoutShell>
                  </PopoutWindow>
                ))}
                {page && (
                  <Suspense fallback={null}>
                    <WidgetSettingsWindow page={page} setPage={setPage} onClose={() => setPage(null)} widgets={widgets} labelOf={typeName} iconOf={t => typeMeta(t).icon || 'board'}
                      density={density} densityDom={attrs} theme={chartsTheme} setSlotEl={setSlotEl} onOptsFor={optsFor} onShowTab={showTab} onPanelReset={() => panelReset.current?.()}
                      renderPreview={w => <Preview widget={w} />} renderPlace={placeOf} />
                  </Suspense>
                )}
                <Sheet open={sheet === 'methodology'} onClose={() => setSheet(null)} variant="auto" title="Methodology" ariaLabel="Methodology" maxWidth={880}>
                  {sheet === 'methodology' && <Suspense fallback={null}><MethodologyPanel /></Suspense>}
                </Sheet>
                <Sheet open={sheet === 'library'} onClose={() => setSheet(null)} variant="auto" title="Structure library" ariaLabel="Structure library" maxWidth={880}>
                  {sheet === 'library' && <Suspense fallback={null}><StructureProvenance /></Suspense>}
                </Sheet>
                {replay.asking && (
                  <ReplayPanel active={!!replay.cutoff} cutoff={replay.cutoff} onStart={startReplay} onArmPick={replay.pick} onExit={replay.exit} onClose={() => replay.setAsking(false)} />
                )}
                {(tools.comparing || tools.span || tools.ranking) && (
                  <Suspense fallback={null}>
                    <ChartTools tools={tools} charts={drill.chartApiById} activeChart={drill.activeChartRef} color={colorInUse() || 'A'}
                      lists={arrangementOf(board.widgets).lists.map(id => [id, bus.get(id)]).filter(([, v]) => v && !v.day && v.total > 0 && v.total <= RANKABLE).map(([id, v]) => ({ id, name: v.screenName }))}
                      hosts={board.widgets.filter(w => (w.wtabs?.length || 0) < MAX_TABS).map(w => ({ id: w.id, label: nameOf(w) }))}
                      onDock={opts => { tools.close('ranking'); addWidget('periodsort', opts) }}
                      onTab={(id, opts) => { tools.close('ranking'); acts.onReplace(id, addWidgetTab(widgets.find(w => w.id === id), { type: 'periodsort', color: colorInUse() || 'A', opts })) }} />
                  </Suspense>
                )}
                {creating !== null && (
                  <Suspense fallback={null}>
                    <CreatePanel open={creating} onClose={() => setCreating(false)} bus={bus} door={door}
                      place={{ fits, newList: opts => addWidget(RESULTS, opts), add: addWidget, formula: setFormula }} />
                  </Suspense>
                )}
                {formula && <Suspense fallback={null}><FormulaDoor words={formula} onClose={() => setFormula(null)} onScan={openScan} /></Suspense>}
                <AgentBridge bus={bus} />
              </div>
            </ScreenerBoardContext.Provider>
          </WidgetDockContext.Provider>
        </WidgetLookContext.Provider>
      </WorkspaceContext.Provider>
    </HostWidgetsContext.Provider>
  )
}
