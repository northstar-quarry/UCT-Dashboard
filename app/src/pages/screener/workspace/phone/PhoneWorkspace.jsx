// The Screener's boards on a phone (dark behind `screener_workspace_enabled`). A phone's board is one column, kept apart
// from the computer's and the tablet's; one widget is on show at a time, the full width, and a strip names the others.
// The widgets, the rules, the saving and everything they share are the computer's own (ScreenerWorkspace.jsx); a stock
// that is pressed opens its chart over the board (StockSheet.jsx).
import { Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import useFollowMainChart from '../../../../components/chart/pane/useFollowMainChart'
import { approvedChecklist } from '../../../../components/howTo/howToChecklists'
import Sheet from '../../../../components/mobile/Sheet'
import { SkeletonTable } from '../../../../components/Skeleton'
import UIcon from '../../../../components/ui/UIcon'
import { AuthContext } from '../../../../context/AuthContext'
import usePreferences from '../../../../hooks/usePreferences'
import lazy from '../../../../utils/lazyWithRetry'
import useDrillWorkspace from '../../../breadth/drill/drillWorkspace'
import { WidgetDockContext } from '../../../charts/density/widgetDock'
import '../../../charts/density/boardDensity.css'
import { WorkspaceContext } from '../../../charts/WorkspaceContext'
import { fmtDay } from '../../../charts/widgets/scanLibrary'
import '../../focus/FocusMenus.module.css'
import focus from '../../focus/FocusScreener.module.css'
import useDescribe from '../../focus/useDescribe'
import { useNameDialog } from '../../focus/useNameDialog'
import AgentBridge from '../AgentBridge'
import { handToBuilder } from '../arrival'
import { boardColors, dress, undress } from '../boardColors'
import boardItems from '../boardItems'
import useBoardLook from '../boardLook'
import { MAX_NAME, WORKSPACE_PREF, asColumn, inOrder, roomInColumn, sanitize } from '../boardModel'
import { createPlan } from '../createApi'
import { screenItem } from '../createPlan'
import { presetsFor } from '../presets'
import ScanBuilder from '../ScanBuilder'
import { ScreenerBoardContext, useBus } from '../screenBus'
import useActs from '../useActs'
import useCommunity from '../useCommunity'
import useScreenerWorkspace from '../useScreenerWorkspace'
import useSharedBoard, { UNSAVED } from '../useSharedBoard'
import { PHONE_TYPES, RESULTS, typeMeta, typeName, typesFor } from '../widgetTypes'
import { Hub, List } from './JoystickList'
import PhoneWidget from './PhoneWidget'
import RowSheet from './RowSheet'
import css from './Phone.module.css'

const stockSheet = () => import('./StockSheet')
const StockSheet = lazy(stockSheet)
const CreatePanel = lazy(() => import('../CreatePanel'))
const FormulaDoor = lazy(() => import('../FormulaDoor'))
const MethodologyPanel = lazy(() => import('../../../../components/screener/MethodologyPanel'))
const StructureProvenance = lazy(() => import('../../../../components/screener/StructureProvenance'))
const TIER = 'phone'
const TYPES = Object.keys(PHONE_TYPES)
const ON_A_CHART = Object.freeze(['A']) // every widget is on this colour, and a stock's chart is one press away
const ROWS = Object.freeze({ rows: 'two' }) // a finger high, with the setup and the small chart, as a phone's list has always been
const FULL = 'This board is full. Remove a widget first.'
const NO_CHROME = Object.freeze({})

export default function PhoneWorkspace({ modeTabs = null }) {
  const [workspace, api] = useScreenerWorkspace(TIER)
  const { board, settings, save, waiting } = workspace
  const { prefs } = usePreferences()
  const howTo = useContext(AuthContext)?.howToChecklistsEnabled === true ? approvedChecklist('screener.stocks') : null
  const chartsTheme = prefs?.charts_theme || 'default'
  // The boards made on a computer: they can be copied here, and their colours are worn until a phone's are chosen.
  const stored = prefs?.[WORKSPACE_PREF]
  const computer = useMemo(() => (stored ? sanitize(stored, { presets: presetsFor(null), types: typesFor(null), tier: null }) : null), [stored])
  const worn = settings.match === undefined && !settings.theme && computer ? computer.settings : settings
  const setTheme = useCallback(theme => api.setSetting('theme', theme ? { id: theme.id, name: theme.name } : undefined), [api])
  const { attrs } = useBoardLook(false, worn.theme, setTheme)
  const { mainSettings } = useFollowMainChart()
  const colors = useMemo(() => boardColors(worn, mainSettings || prefs?.chart_settings), [worn, mainSettings, prefs?.chart_settings])
  const widgets = useMemo(() => dress(inOrder(board.widgets), colors), [board.widgets, colors])
  const live = useDrillWorkspace({ chartsTheme, widgetCanvasByType: NO_CHROME, widgetCanvasById: NO_CHROME })

  // ── which widget is on show. The list in use stays as it is behind the others; no other widget is kept. ──
  const [chosen, setChosen] = useState(null)
  const [lastList, setLastList] = useState(null)
  const lists = widgets.filter(w => w.type === RESULTS)
  const list = lists.find(w => w.id === lastList) || lists[0] || null
  const front = widgets.find(w => w.id === chosen) || list || widgets[0] || null
  const show = id => {
    setChosen(id)
    if (lists.some(w => w.id === id)) setLastList(id)
  }
  const showList = () => { if (list) show(list.id) }
  // A widget added here comes to the front.
  const [had, setHad] = useState(null) // the ids there were when it was asked for
  const made = had && board.widgets.find(w => !had.includes(w.id))
  if (made) { setHad(null); show(made.id) }

  const [note, setNote] = useState(null) // { text, undo? }
  const say = useCallback(text => setNote(text ? { text } : null), [])
  const put = (type, extra, part = null) => {
    setNote(null)
    if (!roomInColumn(board.widgets)) { say(FULL); return }
    expect(type, part)
    setHad(board.widgets.map(w => w.id))
    api.addWidget(type, extra, roomInColumn(board.widgets))
  }
  const add = (type, opts = null) => put(type, type === RESULTS ? newResults('A', { ...ROWS, ...opts }) : { color: 'A', ...(opts ? { opts } : {}) })
  const [sheet, setSheet] = useState(null) // { of: 'boards' | 'add' | 'widget' | 'tools', id? }
  const doors = useActs({ show, showList, widget: id => setSheet({ of: 'widget', id }) })
  const { bus, visit, ofBoard: shared, newResults, expect } = useSharedBoard({ workspace, say, chartColors: ON_A_CHART, onScreen: doors.showList, addList: (color, opts = null, part = null) => put(RESULTS, newResults(color, { ...ROWS, ...opts }), part) })

  // ── the stock that was pressed ──
  const [stock, setStock] = useState({ open: false, pressed: null })
  const pressStock = useCallback((ticker, row = null) => setStock({ open: true, pressed: { ticker, row } }), [])
  const closeStock = useCallback(() => setStock(s => ({ ...s, open: false })), [])
  const landed = useBus(bus, b => b.main() !== null)
  useEffect(() => { // the chart is fetched once the list is there, so the first press does not wait for it
    if (!landed) return undefined
    const t = setTimeout(() => { stockSheet().catch(() => {}) }, 1200)
    return () => clearTimeout(t)
  }, [landed])
  const phone = useMemo(() => ({ stock: pressStock, ...doors, Hub, List }), [pressStock, doors])
  const ofBoard = useMemo(() => ({ ...shared, phone }), [shared, phone])

  // ── a widget's settings, in a sheet: its own panel, drawn there (charts/density/widgetDock.js) ──
  const [docked, setDocked] = useState(null)
  const [slotEl, setSlotEl] = useState(null)
  const reset = useRef(null)
  const dock = useMemo(() => ({ open: id => setDocked(id || null), dockedId: slotEl ? docked : null, slotEl, setPanelReset: fn => { reset.current = fn } }), [docked, slotEl])
  const { onOpts } = useActs({
    onOpts: (id, opts) => { const w = board.widgets.find(x => x.id === id); if (w) api.setOpts(id, undress(w, { ...w, opts }, colors).opts) },
  })

  // ── the sheets of rows ──
  const [page, setPage] = useState(null) // 'methodology' | 'library' | 'howto'
  const [askName, nameDialog] = useNameDialog()
  const name = async (title, initial, submitLabel, then) => { const n = await askName({ title, label: 'Board name', initial, submitLabel, maxLength: MAX_NAME }); if (n) then(n) }
  const pickBoard = id => { visit.leave(); setNote(null); api.pickBoard(id) }
  const [community, communityDialog] = useCommunity({ workspace, phone: true, onUse: made => { visit.leave(); setNote(null); return api.addPresetBoard(made) } })
  // The list's own title says which screen it has open; two lists are told apart by it here too.
  const nameOf = w => (w.type === RESULTS && lists.length > 1 && (bus.get(w.id)?.screenName || w.opts?.screen?.name) || typeName(w.type))
  const remove = w => { api.removeWidget(w.id); setNote({ text: `${nameOf(w)} is off this board.`, undo: true }) }
  const boards = () => boardItems({
    workspace, api, presets: presetsFor(TIER), tidy: false, onPick: pickBoard,
    onRename: () => name('Rename this board', board.name, 'Rename', n => api.renameBoard(board.id, n)),
    onNew: () => name('A blank board', 'New board', 'Make it', n => { visit.leave(); if (api.addBoard(n)) setSheet({ of: 'add' }) }),
    onStart: p => { visit.leave(); api.addPresetBoard(p) }, community,
    others: (computer?.boards || []).flatMap(b => { const col = asColumn(b, PHONE_TYPES); return col ? [{ id: b.id, name: b.name, copy: () => { visit.leave(); api.addPresetBoard(col) } }] : [] }),
  })
  const adding = () => [{ label: '', rows: TYPES.map(type => ({ key: type, icon: typeMeta(type).icon, label: typeName(type), hint: typeMeta(type).blurb, run: () => add(type) })) }]
  const ofWidget = () => {
    const w = widgets.find(x => x.id === sheet.id), at = widgets.indexOf(w)
    return !w ? [] : [{ label: '', rows: [
      { key: 'settings', icon: 'sliders', label: 'Rows and colors', run: () => setDocked(w.id) },
      { key: 'left', icon: 'chevronLeft', label: 'Move left', off: at === 0, run: () => api.moveInColumn(w.id, -1) },
      { key: 'right', icon: 'chevronRight', label: 'Move right', off: at === widgets.length - 1, run: () => api.moveInColumn(w.id, 1) },
      { key: 'copy', icon: 'copy', label: 'Duplicate', run: () => put(w.type, { color: 'A', ...(w.opts ? { opts: board.widgets.find(x => x.id === w.id).opts } : {}) }) },
      { key: 'remove', icon: 'trash', label: 'Remove from this board', run: () => remove(w) },
    ] }]
  }
  const [builder, setBuilder] = useState(null) // { sent }: the scan builder is open (ScanBuilder.jsx)
  const tools = () => [{ label: '', rows: [
    { key: 'builder', icon: 'screener', label: 'Scan builder', hint: 'Write a screen rule by rule', run: () => setBuilder({ sent: handToBuilder(bus.get(bus.main())?.acts.screenNow()) }) },
    { key: 'methodology', icon: 'book', label: 'Methodology', hint: 'What every column means and where it comes from', run: () => setPage('methodology') },
    { key: 'library', icon: 'library', label: 'Structure library', hint: 'Every setup, and how it is found', run: () => setPage('library') },
    ...(howTo ? [{ key: 'howto', icon: 'info', label: howTo.title || 'How to use this screen', run: () => setPage('howto') }] : []),
  ] }]
  const SHEETS = { boards: ['Boards', boards], add: ['Add a widget', adding], widget: [sheet?.of === 'widget' ? nameOf(widgets.find(w => w.id === sheet.id) || {}) : '', ofWidget], tools: ['Tools', tools] }
  const [title, groups] = SHEETS[sheet?.of] || ['', () => []]

  // ── Create: plain words to a plan, and from the plan to the board (CreatePanel.jsx) ──
  const door = useDescribe(!waiting, createPlan)
  const [creating, setCreating] = useState(null) // null: not opened yet; the panel keeps its plan while it is closed
  const [formula, setFormula] = useState(null)
  const addedNow = useRef(false)
  const adds = fn => (...a) => { addedNow.current = true; fn(...a) }
  const place = {
    fits: type => TYPES.includes(type) && !!roomInColumn(board.widgets), newList: adds(opts => add(RESULTS, opts)), add: adds(add), formula: setFormula,
    done: () => { if (!addedNow.current) showList(); addedNow.current = false },
  }
  const openScan = scan => {
    if (!scan) { say('Your formula is saved. It has no yes or no for each stock, so there is no list to open.'); return }
    const spec = { filters: [{ key: 'scan', op: 'in', value: scan.hash, label: scan.name }] }
    add(RESULTS, { spec, screen: { ...screenItem(scan.name), spec } })
  }

  if (builder) return <ScanBuilder sent={builder.sent} className={css.page} barClass={css.top} buttonClass={css.soft} onBack={brought => { visit.bring(brought); setBuilder(null) }} />

  const problem = save === 'failed' ? null : UNSAVED[save]
  const settingsOf = docked && widgets.find(w => w.id === docked)
  return (
    <WorkspaceContext.Provider value={live}>
      <WidgetDockContext.Provider value={dock}>
        <ScreenerBoardContext.Provider value={ofBoard}>
          <div className={css.page} data-testid="screener-phone" data-charts-theme={chartsTheme} {...attrs}>
            <h1 className="sr-only">Screener</h1>
            <header className={css.top}>
              {modeTabs}
              <button type="button" className={css.board} aria-haspopup="dialog" aria-label={`Boards, ${board.name}`} data-guide="screener.layouts" onClick={() => setSheet({ of: 'boards' })}>
                <span>{board.name}</span><UIcon name="chevronDown" size={13} gold={false} />
              </button>
              {door.available && <button type="button" className={css.soft} aria-haspopup="dialog" data-guide="screener.create" onClick={() => setCreating(true)}><UIcon name="sparkle" size={14} gold={false} />Create</button>}
              <button type="button" className={css.icon} aria-haspopup="dialog" aria-label="Tools" onClick={() => setSheet({ of: 'tools' })}><UIcon name="more" size={18} gold={false} /></button>
            </header>
            <Strip bus={bus} widgets={widgets} front={front?.id} nameOf={nameOf} onShow={show} onAdd={() => setSheet({ of: 'add' })} />
            {(save === 'failed' || problem || note) && (
              <p className={css.said} role="status">
                <span>{save === 'failed' ? 'Your last change is not saved.' : problem || note.text}</span>
                {save === 'failed' ? <button type="button" onClick={api.saveNow}>Try again</button>
                  : !problem && <>{note.undo && <button type="button" onClick={() => { api.undo(); setNote(null) }}>Undo</button>}<button type="button" aria-label="Close this message" onClick={() => setNote(null)}><UIcon name="x" size={14} gold={false} /></button></>}
              </p>
            )}
            <main className={css.stage} key={board.id}>
              {waiting ? <div className={css.waiting}><SkeletonTable rows={10} cols={3} /></div>
                : !front ? <div className={css.waiting}><p>This board is empty.</p><button type="button" className={focus.btnPrimary} onClick={() => setSheet({ of: 'add' })}>Add a widget</button></div>
                  : <>
                    {list && <PhoneWidget key={list.id} widget={list} shown={front === list} onOpts={onOpts} onMore={doors.widget} />}
                    {front !== list && <PhoneWidget key={front.id} widget={front} shown onOpts={onOpts} onMore={doors.widget} />}
                  </>}
            </main>
            {front && list && front !== list && <ListNow bus={bus} id={list.id} by={front.id} onShow={showList} />}

            {stock.pressed && <Suspense fallback={null}><StockSheet bus={bus} pressed={stock.pressed} open={stock.open} onClose={closeStock} listInFront={front === list} /></Suspense>}
            <RowSheet open={!!sheet} onClose={() => setSheet(null)} title={title} groups={sheet ? groups() : []} />
            <Sheet open={!!settingsOf} onClose={() => setDocked(null)} variant="auto" title={settingsOf ? `${typeName(settingsOf.type)} settings` : ''} ariaLabel="Widget settings" bodyClassName={css.settings}>
              <button type="button" className={css.reset} onClick={() => reset.current?.()}>Back to the board&apos;s look</button>
              <div ref={setSlotEl} />
            </Sheet>
            <Sheet open={page === 'howto'} onClose={() => setPage(null)} variant="auto" title={howTo?.title || 'How to use this screen'} ariaLabel="How to use this screen">
              {page === 'howto' && <ol className={focus.howToSteps}>{howTo.steps.map((t, i) => <li key={i}>{t}</li>)}</ol>}
            </Sheet>
            <Sheet open={page === 'methodology'} onClose={() => setPage(null)} variant="auto" title="Methodology" ariaLabel="Methodology">
              {page === 'methodology' && <Suspense fallback={null}><MethodologyPanel /></Suspense>}
            </Sheet>
            <Sheet open={page === 'library'} onClose={() => setPage(null)} variant="auto" title="Structure library" ariaLabel="Structure library">
              {page === 'library' && <Suspense fallback={null}><StructureProvenance /></Suspense>}
            </Sheet>
            {creating !== null && <Suspense fallback={null}><CreatePanel open={creating} onClose={() => setCreating(false)} bus={bus} door={door} types={TYPES} place={place} /></Suspense>}
            {formula && <Suspense fallback={null}><FormulaDoor words={formula} onClose={() => setFormula(null)} onScan={openScan} /></Suspense>}
            {nameDialog}
            {communityDialog}
            <AgentBridge bus={bus} onScreen={doors.showList} />
          </div>
        </ScreenerBoardContext.Provider>
      </WidgetDockContext.Provider>
    </WorkspaceContext.Provider>
  )
}

// Every widget of the board by name, the one on show marked, and a way to add another.
function Strip({ bus, widgets, front, nameOf, onShow, onAdd }) {
  useBus(bus, b => widgets.map(nameOf).join('\n') + (b.main() || '')) // a list's name is its open screen's
  const on = useRef(null)
  useEffect(() => { on.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }) }, [front])
  return (
    <div className={css.strip}>
      <div role="tablist" aria-label="Widgets on this board">
        {widgets.map(w => (
          <button key={w.id} ref={w.id === front ? on : undefined} type="button" role="tab" aria-selected={w.id === front} onClick={() => onShow(w.id)}><span>{nameOf(w)}</span></button>
        ))}
      </div>
      <button type="button" className={css.icon} aria-label="Add a widget" aria-haspopup="dialog" onClick={onAdd}><UIcon name="plus" size={16} gold={false} /></button>
    </div>
  )
}

// What a press in this widget did to the list, which is out of sight behind it, and the way there.
function ListNow({ bus, id, by, onShow }) {
  const v = useBus(bus, b => b.get(id))
  const part = useBus(bus, b => b.parts(id).find(p => p.by === by) || null)
  if (!v || !(part || v.day)) return null
  return (
    <p className={css.now} role="status">
      <span>{v.screenName} shows {part ? <>only <b>{part.text}</b></> : <>the list of <b>{fmtDay(v.day)}</b></>}</span>
      <button type="button" onClick={onShow}>See the list</button>
    </p>
  )
}
