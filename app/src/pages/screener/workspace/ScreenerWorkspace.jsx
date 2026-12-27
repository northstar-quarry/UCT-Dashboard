// The Screener as boards of widgets, on the Charts page's frame, grid, menus and look (dark behind
// `screener_workspace_enabled`). This page is the shell: the top bar, the open board, what is popped
// out or floating, and the wiring its widgets share. boardModel.js holds the boards' rules,
// useScreenerWorkspace.js their saving, screenBus.js what the lists tell the widgets beside them.
import { Suspense, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AuthContext } from '../../../context/AuthContext'
import lazy from '../../../utils/lazyWithRetry'
import { AgentDockButton } from '../../../agent/AgentProvider'
import useFollowMainChart from '../../../components/chart/pane/useFollowMainChart'
import { SkeletonTable } from '../../../components/Skeleton'
import UIcon from '../../../components/ui/UIcon'
import usePreferences, { parsePref } from '../../../hooks/usePreferences'
import useDrillWorkspace from '../../breadth/drill/drillWorkspace'
import { HostWidgetsContext } from '../../charts/hostWidgets'
import PopoutShell from '../../charts/popout/PopoutShell'
import PopoutWindow from '../../charts/popout/PopoutWindow'
import ReplayPanel from '../../charts/ReplayPanel'
import { chartTypeCanvasEntry, widgetOwnChrome } from '../../charts/widgetChrome'
import { addWidgetTab, patchWidgetTabOpts, setActiveWidgetTab } from '../../charts/widgetTabs'
import { WorkspaceContext } from '../../charts/WorkspaceContext'
import WorkspaceShotButton from '../../charts/WorkspaceShotButton'
import WidgetHost from '../../charts/WidgetHost'
import WidgetPlace from './WidgetPlace'
import { WidgetDockContext } from '../../charts/density/widgetDock'
import { WidgetLookContext } from '../../charts/density/WidgetSettingsSection'
import '../../charts/density/boardDensity.css'
import styles from '../../charts/ChartsWorkspace.module.css'
import useDescribe from '../focus/useDescribe'
import '../focus/FocusMenus.module.css'
import AgentBridge from './AgentBridge'
import { handToBuilder } from './arrival'
import { themeAllChartWidgets } from '../../../components/chart/chartThemes'
import { boardColors, dress, rejoin, undress, withValues } from './boardColors'
import BoardTabs from './BoardTabs'
import { OwnChart } from './ChartKeys'
import { MAX_BOARDS, MAX_TABS, MAX_WIDGETS, inFront, roomBeside, roomFor } from './boardModel'
import { createPlan } from './createApi'
import { screenItem } from './createPlan'
import useBoardLook from './boardLook'
import { OPTION_PRESETS, presetsFor } from './presets'
import ScanBuilder from './ScanBuilder'
import { ScreenerBoardContext, readOnlyBus, useScreenerBoard } from './screenBus'
import ScreenerBoard, { BoardWidget } from './ScreenerBoard'
import { SCREENER_HOST } from './screenerWidgets'
import { OPTIONS, STOCKS, onSide, sideOf } from './sides'
import useActs from './useActs'
import useAgentRoom from './useAgentRoom'
import useChartTools from './useChartTools'
import useCommunity from './useCommunity'
import useHelp from './useHelp'
import useKeptSymbols, { SYMBOLS } from './useKeptSymbols'
import useReplay from './useReplay'
import useScreenerWorkspace from './useScreenerWorkspace'
import useSharedBoard, { UNSAVED, arrangementOf } from './useSharedBoard'
import { AddWidgetMenu, LayoutsMenu, ToolsMenu } from './WorkspaceMenus'
import { MENU_TYPES, RESULTS, TYPES, isOptionType, typeMeta, typeName } from './widgetTypes'
import css from './Workspace.module.css'

const WidgetSettingsWindow = lazy(() => import('../../charts/density/WidgetSettingsWindow'))
const CreatePanel = lazy(() => import('./CreatePanel'))
const FormulaDoor = lazy(() => import('./FormulaDoor'))
const ChartTools = lazy(() => import('./ChartTools'))
const SHOT_EXCLUDE = [styles.rzHandle, styles.rzPlaceholder]
const NO_CHROME = Object.freeze({})
const NO_ROOM = 'There is no room left on this board for that widget. Close or shrink one first.'
const WINDOW_BLOCKED = 'Your browser blocked the pop-out window. Allow pop-ups for this site, then try again.'
const ALL_USED = `You have ${MAX_BOARDS} boards, the most there can be. Delete one and the options boards have room.`
const RANKABLE = 5000 // the most stocks a list hands over at once (exportCsv.js)
const tabsOf = w => w?.wtabs?.length || 0
const boxesOf = widgets => widgets.map(w => [w.id, w.x, w.y, w.w, w.h].join()).join(';') // a place shown for a new widget is good for these alone
const WINDOWS = 'windows' // the setting that holds the widgets in windows of their own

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

/** `side`: which of the page's two sets of boards is wanted, Stocks or Options (sides.js); `onSide(side)`: the other one is in
 *  front, because of something else than the switch (an undo, UCT Agent, a link). */
export default function ScreenerWorkspace({ modeTabs = null, tier = null, side = STOCKS, onSide: tellSide = null }) {
  const [workspace, api] = useScreenerWorkspace(tier, side)
  const { board, boards, settings, save, waiting } = workspace, here = workspace.side
  const ofSide = useMemo(() => ({ ...workspace, boards: onSide(workspace.boards, here), deleted: workspace.deleted.filter(d => sideOf(d.board) === here) }), [workspace, here])
  const full = boards.length >= MAX_BOARDS
  const optionData = useContext(AuthContext)?.optionsScreenerEnabled === true
  const { prefs } = usePreferences()
  const chartsTheme = prefs?.charts_theme || 'default'
  // Edge to edge, or cards with gaps: as the member has /charts, until they choose for these boards.
  const merged = typeof settings.merged === 'boolean' ? settings.merged : parsePref(prefs?.charts_merged, false) === true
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
  // Main charts share the look of the /charts chart, so one of them writes it for all; a chart in a tab has its own.
  const themeCharts = (theme, also = w => w) => themeAllChartWidgets(board.widgets.map(w => also(w.type === 'chart' ? withMain(w) : w)), theme, mainSettings).widgets
    .forEach((w, i) => { if (w !== board.widgets[i]) api.replaceWidget(w.id, w.type === 'chart' ? { ...w, opts: splitOpts(w.opts) } : w) })
  const doors = useActs({
    floatNewWidget: type => addWidget(type),
    applyThemeToAllCharts: theme => themeCharts(theme),
    // The whole board: its charts, and every other widget, one with colours of its own too. (While they follow the chart
    // its theme is theirs already.)
    applyThemeToAllWidgets: theme => { themeCharts(theme, rejoin); if (!matching) setTheme(theme) },
  })
  const openReplay = useCallback(() => replayDoor.current(), [])
  const replay = useReplay(openReplay)
  const [note, setNote] = useState(null)
  const share = useSharedBoard({ workspace, say: setNote, toStocks: tellSide && (() => tellSide(STOCKS)), addList: (color, opts = null, part = null) => put(RESULTS, share.newResults(color, opts), undefined, part) })
  const { bus, places, visit, ofBoard } = share
  const tools = useChartTools({
    replay, needChart: () => needChart(), setTf: tf => setTf(tf), say: setNote,
    listOf: id => { const list = bus.get(id); return list && { name: list.screenName, stocks: list.acts.everyStock } },
  })
  const live = useMemo(() => withValues(drill, {
    ...doors, ...replay.values, ...tools.values, matchChart: { on: matching, chartId: null }, setMatchChart: on => api.setSetting('match', on ? undefined : false),
  }), [drill, doors, replay.values, tools.values, matching, api])

  const keepSymbols = useCallback(kept => api.setSetting(SYMBOLS, kept), [api])
  useKeptSymbols({ store: drill.groupSymsStore, setGroupSym: drill.setGroupSym, bus, boards, board, saved: settings[SYMBOLS], waiting, keep: keepSymbols })
  // A widget added joins the list in use, so it is about the stock being looked at.
  const colorInUse = () => bus.get(bus.main())?.color
  const { leave } = visit
  const pickBoard = useCallback(id => { leave(); api.pickBoard(id) }, [api, leave])
  // A press on Stocks | Options brings that side in front; a side that came in front by itself is told to the switch.
  const pressed = useRef(side)
  useLayoutEffect(() => {
    if (waiting) return
    const press = pressed.current !== side
    pressed.current = side
    if (side === here) return
    if (press && api.openSide(side)) { setNote(null); setPage(null); return }
    if (press) setNote(ALL_USED)
    tellSide?.(here)
  }, [side, here, waiting, api, tellSide])

  // ── widgets in a window of their own. This visit only; closing the window puts the widget back in
  //    its place. (Charts' Float button is switched off there, so there is none here.) ──
  const [away, setAway] = useState([]) // ids
  // Which ones are kept, so a reload (which closes every window) can offer them again.
  const keepAway = useCallback(ids => { setAway(ids); api.setSetting(WINDOWS, ids.length ? ids : undefined) }, [api])
  const awayNow = useRef(away)
  useLayoutEffect(() => { awayNow.current = away })
  const back = useCallback(id => { if (awayNow.current.includes(id)) keepAway(awayNow.current = awayNow.current.filter(x => x !== id)) }, [keepAway])
  const wereAway = away.length || !Array.isArray(settings[WINDOWS]) ? [] : board.widgets.filter(w => settings[WINDOWS].includes(w.id))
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
  const openMade = ({ stocks, ...made }) => {
    leave()
    setNote(null)
    const board = api.addPresetBoard(made)
    if (board) for (const [color, stock] of Object.entries(stocks || {})) drill.setGroupSym(color, stock)
    return board
  }
  const [community, communityDialog] = useCommunity({ workspace, onUse: openMade })
  const newBoard = () => { const made = api.addBoard('New board'); if (made) setNaming({ id: made.id, text: made.name }) }
  const [adding, setAdding] = useState(false)
  const [builder, setBuilder] = useState(null) // { sent }: the scan builder is open (ScanBuilder.jsx)
  const help = useHelp({ keys: !builder, steps: here === OPTIONS ? 'screener.options' : 'screener.stocks' })
  const makes = useMemo(() => (optionData ? MENU_TYPES : MENU_TYPES.filter(t => !isOptionType(t))), [optionData])
  const room = useAgentRoom()
  const [body, setBody] = useState(null)
  // From the Add widget menu. One that others must give up room for is shown first (AddGhost.jsx).
  const [pending, setPending] = useState(null) // { board, type, name, commit, place, mutations }
  const [refused, setRefused] = useState(null) // the widgets it was refused beside: any change to them takes the words away
  const fits = type => board.widgets.length < MAX_WIDGETS && !!roomFor(board.widgets, type, TYPES)
  const put = (type, extra, chosen, part = null) => { share.expect(type, part); api.addWidget(type, extra, chosen) }
  // `stock`: the one the widget is about, put on its color, so the chart and the news there turn to it.
  const addWidget = (type, opts = null, stock = null) => {
    const extra = type === RESULTS ? share.newResults(colorInUse(), opts) : { color: colorInUse(), ...(opts ? { opts } : {}) }
    return seat(type, extra, chosen => { put(type, extra, chosen); if (stock) drill.setGroupSym(extra.color || 'A', stock) })
  }
  const seat = (type, extra, commit = chosen => put(type, extra, chosen)) => {
    let room = roomFor(board.widgets, type, TYPES)
    if (type === 'periodsort' && !(room && !room.resize.length)) room = roomBeside(board.widgets, type, TYPES) || room
    setNote(null)
    setRefused(room ? null : board.widgets)
    if (!room) return false
    if (room.resize.length) { setPending({ board: board.id, at: boxesOf(board.widgets), type, name: extra?.opts?.screen?.name, commit, place: room.box, mutations: room.resize }); return false }
    commit()
    return true
  }
  // The chart tools need a chart: with none in front on the board, one is added. False while the member is still asked
  // where it goes, or when there is no room (which is said).
  const needChart = () => arrangementOf(board.widgets).charts.length > 0 || addWidget('chart')
  useLayoutEffect(() => { replayDoor.current = () => { if (needChart()) replay.setAsking(true) } })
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
      <WidgetPlace tab={!!tab} hosts={board.widgets.filter(h => h.id !== slotId && tabsOf(h) + 1 + tabsOf(slot) <= MAX_TABS).map(h => [h.id, nameOf(h)])}
        onDuplicate={() => { setPage(null); seat(w.type, { color: w.color, ...(w.opts ? { opts: w.opts } : {}) }) }}
        onInto={into => { keepStock(from, api.tabInto(slotId, into)); setPage(`w:${into}`) }}
        onOut={() => { setPage(null); seat(w.type, null, chosen => keepStock(from, api.untab(slotId, tab, chosen))) }} />
    )
  }
  const refusal = refused === board.widgets ? NO_ROOM : null

  // ── Create: plain words to a plan, and from the plan to the board (CreatePanel.jsx) ──
  const door = useDescribe(!waiting, createPlan)
  const [creating, setCreating] = useState(null) // null: not opened yet; the panel keeps its plan while it is closed
  const [asked, setAsked] = useState({ n: 0, words: null }) // what UCT Agent was asked to make
  const [formula, setFormula] = useState(null) // the words the formula builder opens with
  const openScan = (scan, unread = false) => {
    if (unread) { setNote('Your formula is saved, but its list could not be opened just now.'); return }
    if (!scan) { setNote('Your formula is saved. It has no yes or no for each stock, so there is no list to open.'); return }
    const spec = { filters: [{ key: 'scan', op: 'in', value: scan.hash, label: scan.name }] }
    addWidget(RESULTS, { spec, screen: { ...screenItem(scan.name), spec } })
  }

  // The scan builder takes the page's place; the windows the member opened stay open beside it.
  return (<>
    {builder && <ScanBuilder sent={builder.sent} className={styles.workspace} barClass={styles.workspaceHeader} buttonClass={styles.tbSoft} onBack={brought => { visit.bring(brought); setBuilder(null) }} />}
    <HostWidgetsContext.Provider value={SCREENER_HOST}>
      <WorkspaceContext.Provider value={live}>
        <WidgetLookContext.Provider value={look}>
          <WidgetDockContext.Provider value={dock}>
            <ScreenerBoardContext.Provider value={ofBoard}>
              {!builder && <div className={`${styles.workspace} ${css.page}`} data-testid="screener-workspace" data-charts-theme={chartsTheme} style={room} {...attrs}>
                <h1 className="sr-only">Screener</h1>
                <header className={styles.workspaceHeader}>
                  {modeTabs && <div className={css.modes}>{modeTabs}</div>}
                  <BoardTabs boards={ofSide.boards} full={full} openId={board.id} api={api} onPick={pickBoard} naming={naming} setNaming={setNaming} onNew={newBoard} />
                  <LayoutsMenu workspace={ofSide} full={full} api={api} presets={here === OPTIONS ? OPTION_PRESETS : presetsFor(tier)} onPick={pickBoard} onRename={nameBoard} onNew={newBoard} community={community} />
                  <span className={styles.tbSep} aria-hidden="true" />
                  <AddWidgetMenu widgets={board.widgets} onAdd={type => addWidget(type)} open={adding} setOpen={setAdding} options={!optionData ? 'none' : here === OPTIONS ? 'first' : 'after'} />
                  {door.available && <button type="button" className={styles.tbSoft} aria-haspopup="dialog" aria-expanded={!!creating} data-guide="screener.create" title="Describe any scan, board, column or widget in your own words" onClick={() => setCreating(true)}><UIcon name="sparkle" size={13} gold={false} />Create</button>}
                  <button type="button" className={styles.tbSoft} aria-haspopup="dialog" aria-expanded={!!page} aria-label="Widget settings" title="Widget settings" onClick={() => setPage(p => (p ? null : 'looks'))}><UIcon name="sliders" size={13} gold={false} /><span className={css.wideOnly}>Widget settings</span></button>
                  <ToolsMenu items={[
                    ['screener', 'Scan builder', () => setBuilder({ sent: handToBuilder(bus.get(bus.main())?.acts.screenNow()) })],
                    ['sliders', 'Custom-Period Sort', tools.arm, tools.arming],
                    ['graph', 'Compare Symbols', () => tools.compare(), !!tools.comparing],
                    ['play', 'Replay Mode', openReplay, !!replay.cutoff],
                    ...help.rows.map(r => [r.icon, r.label, r.run, false, r.hint]),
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
                    onClick={() => api.setSetting('merged', !merged)}><UIcon name="columns" size={16} gold={false} /></button>
                  <AgentDockButton className={styles.tbSoft} />
                </header>
                <div className={styles.workspaceRow}>
                  <div className={styles.workspaceMainCol}>
                    <main ref={setBody} className={`${styles.workspaceBody} ${merged ? styles.workspaceBodyMerged : ''}`}>
                      {waiting ? <div className={css.waiting}><SkeletonTable rows={12} cols={6} /></div>
                        : body && <ScreenerBoard key={board.id} widgets={widgets} away={away} api={api} acts={acts} gap={gap} merged={merged} body={body} onAdd={() => setAdding(true)} onDescribe={door.available ? () => setCreating(true) : null}
                          pending={pending?.board === board.id && pending.at === boxesOf(board.widgets) ? pending : null} setPending={setPending} onPlace={placePending} />}
                    </main>
                  </div>
                </div>
                {page && (
                  <Suspense fallback={null}>
                    <WidgetSettingsWindow page={page} setPage={setPage} onClose={() => setPage(null)} widgets={widgets} labelOf={typeName} iconOf={t => typeMeta(t).icon || 'board'}
                      density={density} densityDom={attrs} theme={chartsTheme} setSlotEl={setSlotEl} onOptsFor={optsFor} onShowTab={showTab} onPanelReset={() => panelReset.current?.()}
                      renderPreview={w => <Preview widget={w} />} renderPlace={placeOf} />
                  </Suspense>
                )}
                {help.sheets}
                {replay.asking && (
                  <ReplayPanel active={!!replay.cutoff} cutoff={replay.cutoff} onStart={startReplay} onArmPick={replay.pick} onExit={replay.exit} onClose={() => replay.setAsking(false)} />
                )}
                {(tools.comparing || tools.span || tools.ranking) && (
                  <Suspense fallback={null}>
                    <ChartTools tools={tools} charts={drill.chartApiById} activeChart={drill.activeChartRef} color={colorInUse() || 'A'}
                      lists={arrangementOf(board.widgets).lists.map(id => [id, bus.get(id)]).filter(([, v]) => v && !v.day && v.total > 0 && v.total <= RANKABLE).map(([id, v]) => ({ id, name: v.screenName }))}
                      hosts={board.widgets.filter(w => tabsOf(w) < MAX_TABS).map(w => ({ id: w.id, label: nameOf(w) }))}
                      onDock={opts => { tools.close('ranking'); addWidget('periodsort', opts) }}
                      onTab={(id, opts) => { tools.close('ranking'); acts.onReplace(id, addWidgetTab(widgets.find(w => w.id === id), { type: 'periodsort', color: colorInUse() || 'A', opts })) }} />
                  </Suspense>
                )}
                {communityDialog}
                {creating !== null && (
                  <Suspense fallback={null}>
                    <CreatePanel key={asked.n} start={asked.words} open={creating} onClose={() => setCreating(false)} bus={bus} door={door} tier={tier} types={makes} options={here === OPTIONS}
                      place={{ fits, newList: opts => addWidget(RESULTS, opts), add: addWidget, formula: setFormula, newBoard: openMade, roomForBoard: !full, say: setNote }} />
                  </Suspense>
                )}
                {formula && <Suspense fallback={null}><FormulaDoor words={formula} onClose={() => setFormula(null)} onScan={openScan} /></Suspense>}
                <AgentBridge share={share} workspace={workspace} api={api} tier={tier} options={optionData} onTake={() => { setPending(null); setNote(null) }}
                  onCreate={door.available ? words => { setAsked(a => ({ n: a.n + 1, words })); setCreating(true) } : null} />
              </div>}
              {!waiting && widgets.filter(w => away.includes(w.id)).map(w => (
                <PopoutWindow key={w.id} title={`UCT — ${typeName(w.type)}`} width={900} height={700} onClose={() => back(w.id)} onBlocked={() => { back(w.id); setNote(WINDOW_BLOCKED) }}>
                  <PopoutShell theme={chartsTheme}><BoardWidget widget={w} acts={acts} merged={false} /></PopoutShell>
                  {inFront(w).type === 'chart' && <OwnChart color={inFront(w).color} />}
                </PopoutWindow>
              ))}
            </ScreenerBoardContext.Provider>
          </WidgetDockContext.Provider>
        </WidgetLookContext.Provider>
      </WorkspaceContext.Provider>
    </HostWidgetsContext.Provider>
  </>)
}
