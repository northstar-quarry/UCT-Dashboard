// The Journal: a workspace of boards (behind `journal_workspace_enabled`). This is the shell: the one bar
// (WorkspaceBar.jsx), the open board or page under it, and the one window beside it (windows.jsx). boardModel.js
// holds the rules, useJournalBoards.js the saved state, and useBoardData.js loads a whole board in one request.
import { Suspense, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { AuthContext } from '../../../context/AuthContext'
import { useIsPhone, useIsTablet } from '../../../hooks/useBreakpoint'
import useJ2SelectedAccount from '../hooks/useJ2SelectedAccount'
import lazyChunk from '../lib/lazyChunk'
import { MAX_WIDGETS } from './boardModel'
import { canLeave, cardOf, explained, widgetDef } from './widgetRegistry'
import { SAVED_TYPE } from './parts'
import { lookOf } from './workspaceSettings'
import useJournalLook from './journalLook'
// The Charts board's look system, shared as is: its stylesheet (data-dn-* hooks), its settings page and their contexts.
import '../../charts/density/boardDensity.css'
import { isDesktopApp } from '../../../lib/desktopBridge'
import { loadWidgetList, onWidgetsChanged } from '../lib/builtWidgets'
import { viewOf } from './filters'
import { Panel } from './panelKit'
import WorkspaceBar from './WorkspaceBar'
import { JournalSettingsContext } from './settingsContext'
import { BoardChartContext, createPickStore } from '../lib/boardChart'
import useBoardAddress, { useAddress } from './useBoardAddress'
import useOpensAt from './useOpensAt'
import { NOTEBOOK_WIDGET, boardFor, isNotebookBoard, pathOf } from './sections'
import { filterSearch } from '../lib/filterAddress'
import { claimFirstRunStage } from '../../../components/firstRun/firstRunStage'
import { NOTEBOOK_PATH } from '../lib/journalRoutes'
import { forgetPlaces, placeOf, rememberPlace } from '../lib/wayBack'
import useJournalBoards from './useJournalBoards'
import useBoardData from './useBoardData'
import useKeptRoom, { keepRoom, roomOf } from './keptRoom'
import { EXAMPLE_HINT, EXAMPLE_NOTE, NOT_LOADED, THE_FIGURES } from './boardWords'
import { loadBoard } from './loadWorkspace'
import { DoorBody, DoorBoundary, lazyDoor } from '../../../components/lazyDoor'
import { WindowGuard } from '../components/Guard'
import Toast from '../components/Toast'
import s from './Board.module.css'

const BoardLead = lazyChunk(() => import('./BoardLead'))
// The grid and every view a widget draws: a board needs them, the Notebook alone on its board does not (loadWorkspace.js
// asks for them beside this file when the address is a board's).
const boardDoor = lazyDoor(loadBoard)
const windows = lazyDoor(() => import('./windows'))
const BLOCKED = 'Your browser blocked the window. Allow pop-ups for this site, then open it again.'
/** Both in hand, so the page draws them at once (a test, or a page that knows it will need them). */
export const loadAllOfIt = () => Promise.all([boardDoor.preload(), windows.preload()])
// Whatever the page did not need at first is fetched once it is quiet, so the first press opens it at once.
const soon = (fn) => (typeof requestIdleCallback === 'function' ? requestIdleCallback(fn, { timeout: 4000 }) : setTimeout(fn, 1500))

// A window whose code did not arrive says so and can be asked for again; the board under it is untouched.
function WindowFailed({ onRetry, onClose, opener }) {
  return (
    <Panel title="Could not open" onClose={onClose} opener={opener} testId="window-failed" foot={<><span /><button type="button" className={s.quiet} onClick={onRetry}>Try again</button></>}>
      <p className={s.wNote} role="alert">This window could not be loaded. Check your connection and try again.</p>
    </Panel>
  )
}

const NONE = Object.freeze([])
// The kinds of `open` that are tabs of the one Customize window (windows.jsx).
const CUSTOMIZE = new Set(['picker', 'boards', 'settings'])

export const BUILD_FAILED = 'The builder could not be opened. Try again in a moment.'
const BUILDER_ROOT = '[data-widget-builder-root]'
function useBuildYourOwn({ api, board, uid, navigate, onSaid }) {
  const live = useRef({ api, board, onSaid })
  live.current = { api, board, onSaid }
  const stop = useRef(null)
  useEffect(() => () => stop.current?.(), [])
  return async (returnFocus) => {
    if (stop.current) return
    let before
    try { before = new Set((await loadWidgetList()).map(d => d.id)) } catch { before = null }
    let mod
    try { mod = await import('../components/notebook/widgetBuilder/openWidgetBuilder.js') } catch { live.current.onSaid(BUILD_FAILED); return }
    const off = onWidgetsChanged(async () => {
      if (!before) return
      let now
      try { now = await loadWidgetList() } catch { return }
      for (const d of now) {
        if (before.has(d.id)) continue
        before.add(d.id)
        const { api: a, board: b, onSaid: say } = live.current
        const title = String(d.name || 'My widget').slice(0, 60)
        say(a.addWidget(SAVED_TYPE, { title, opts: { defId: d.id } })
          ? `${title} added to ${b.name}.`
          : `${title} is saved. A board holds up to ${MAX_WIDGETS} widgets, so remove one to add it.`)
      }
    })
    try {
      mod.openWidgetBuilder({ editor: null, uid, start: 'examples', returnFocus, ...(typeof navigate === 'function' ? { navigate } : {}) })
    } catch { off(); live.current.onSaid(BUILD_FAILED); return }
    // The builder sits on its own root; when that root goes, the builder has closed.
    const seen = new MutationObserver(() => { if (!document.querySelector(BUILDER_ROOT)) stop.current?.() })
    seen.observe(document.body, { childList: true })
    stop.current = () => { stop.current = null; seen.disconnect(); setTimeout(off, 1500) }   // a save answered as it closes still counts
  }
}

// `into`: the widget whose slot the next one goes into as a tab; `onGhost` shows where a widget would land.

const NO_MENU = Object.freeze({ items: [], newAccount: () => {} })
const reads = w => { const d = widgetDef(w.type); return Boolean(d && (d.plan || d.saved || d.follows)) }
// Which of the bar's two controls anything on the board obeys: a control nothing follows is not shown.
export const usesFilters = widgets => widgets.some(reads)
export const usesDates = widgets => widgets.some(w => { const d = widgetDef(w.type); return reads(w) && !d.ownRange && !d.ownDates })

/** The Journal: one bar and one board under it. JournalLayout hands it the rest: `settings` (the account's), `page`
 *  (what the address draws when no board stands for it, and the Notebook itself) and `menu` (the bar's More). */
export default function JournalWorkspace({ settings = null, page = null, menu = NO_MENU, moreRef = null }) {
  const phone = useIsPhone()
  const tablet = useIsTablet()
  const feelings = settings ? settings.emotionTags || NONE : null
  const [boards, saved] = useJournalBoards(true, tablet ? 'tablet' : null, { ...useAddress(), feelings })
  const { showsPage, section, go, named } = useBoardAddress(boards, saved, feelings)
  // A board just made is opened, and deleting the open one opens its neighbour, from whatever page the member is on.
  const api = useMemo(() => {
    const open = make => (...a) => { const did = make(...a); if (did) go(); return did }
    return {
      ...saved,
      addBoard: open(saved.addBoard), addPresetBoard: open(saved.addPresetBoard), duplicateBoard: open(saved.duplicateBoard),
      takeStarters: open(saved.takeStarters),
      deleteBoard: (id) => { const here = !showsPage && saved.peek().boardId === id; const did = saved.deleteBoard(id); if (did && here) go(); return did },
    }
  }, [saved, go, showsPage])
  const { accountId } = useJ2SelectedAccount()
  // { kind, id?, opener, into? }: Customize on one of its tabs ('picker' | 'boards' | 'settings'), 'filters', a 'widget'.
  const [open, setOpen] = useState(null)
  const customizing = Boolean(open) && CUSTOMIZE.has(open.kind) && !open.into
  // Widgets open in their own window (this visit only: a window closes with the page), where a new one would land,
  // and the widget the settings window just showed on the board.
  const [popped, setPopped] = useState(() => new Set())
  const [ghost, setGhost] = useState(null)
  const [focusId, setFocusId] = useState(null)
  // A widget open in its own window is saved as such (`pop`), so a reload can offer it back. The window closing
  // with the page does not count as the member closing it (PopoutWindow), so only their own close clears it.
  const drop = (id) => {
    setPopped((p) => { const n = new Set(p); n.delete(id); return n })
    setDeclined(d => new Set(d).add(id))
  }
  const asked = useRef(new Map())        // the windows a member asked for by hand: id -> was it one of its own already
  const pop = (id) => {
    asked.current.set(id, boards.board.widgets.find(w => w.id === id)?.opts?.pop === true)
    setPopped(p => new Set(p).add(id))
    setDeclined((d) => { const n = new Set(d); n.delete(id); return n })
    api.setWidget(id, { opts: { pop: true } })
  }
  const unpop = (id) => { drop(id); api.setWidget(id, { opts: { pop: undefined } }) }
  // The browser refused the window. A member who asked for it is told, and the widget is what it was before the press.
  const [said, setSaid] = useState('')
  const refused = (id) => {
    const was = asked.current.get(id)
    asked.current.delete(id)
    if (was === false) unpop(id)
    else drop(id)
    if (was !== undefined) setSaid(BLOCKED)
  }
  const showOnBoard = (id) => {
    setFocusId(id)
    requestAnimationFrame(() => {
      const el = boardRef.current?.querySelector('[data-focused]')
      const r = el?.getBoundingClientRect()
      // Its top first: a widget taller than the room left is shown from its title down, never from its end.
      if (r && (r.top < 0 || r.bottom > window.innerHeight)) el.scrollIntoView({ block: r.top < 0 || r.height > window.innerHeight * 0.7 ? 'start' : 'nearest', behavior: 'smooth' })
    })
    setTimeout(() => setFocusId(f => (f === id ? null : f)), 1600)
  }
  const view = useMemo(() => viewOf(boards.settings, accountId), [boards.settings, accountId])
  const board = boards.board
  // The Notebook alone on its board is the Notebook's own page, edge to edge (its address is always the Notebook's).
  const alone = !showsPage && isNotebookBoard(board)
  const drawn = !showsPage && !alone
  const here = useLocation()
  const inNotebook = here.pathname.startsWith(NOTEBOOK_PATH)      // it keeps its own look, research and setups too
  // A trade's, a stock's or a day's own page goes back to where it was opened from, by its name.
  useEffect(() => { rememberPlace(placeOf(here, showsPage ? null : board.name)) }, [here, showsPage, board.name])
  useEffect(() => forgetPlaces, [])
  const widgets = drawn ? board.widgets : NONE
  // The "Meet Compass" card waits while a board fills the screen, as it does on Charts: until dismissed it lies over a
  // widget and keeps the Compass button out over it. A Notebook on the board leaves the stage to the Notebook's own tour.
  const fills = !phone && drawn && !widgets.some(w => w.type === NOTEBOOK_WIDGET)
  useEffect(() => (fills ? claimFirstRunStage() : undefined), [fills])
  // The desktop app may open windows without a click: there, what was saved as open opens again (unless its window
  // could not be opened this visit). A browser needs the member's click, so it shows the offer instead.
  const desktop = !phone && !tablet && isDesktopApp()
  const [declined, setDeclined] = useState(() => new Set())
  const openWindows = useMemo(() => {
    if (!desktop) return popped
    const n = new Set(popped)
    for (const w of widgets) if (w.opts?.pop === true && canLeave(w.type) && !declined.has(w.id)) n.add(w.id)
    return n
  }, [desktop, popped, declined, widgets])
  // A row that is clicked goes to the board's chart, when it has one that follows. On a phone the chart is off screen
  // while the list is on it, so a row keeps opening what it opens.
  const [pickStore] = useState(createPickStore)
  const follows = !phone && widgets.some(w => widgetDef(w.type)?.chart === true && w.opts?.pin !== true)
  const chartLink = useMemo(() => ({ store: pickStore, follows }), [pickStore, follows])
  useEffect(() => { soon(() => { loadAllOfIt().catch(() => {}) }) }, [])      // the grid too: from the Notebook, the first board opened is there at once
  const data = useBoardData(widgets, view)
  // Example numbers stand in until the member has enough trades: said once, on the board's bar, not on every card.
  const sample = Object.values(data.cards || {}).some(c => c?.payload?.sample === true)
  const close = () => setOpen(null)
  const show = (kind, e, id) => {
    const opener = e?.currentTarget || null        // read now: the event has forgotten it when the state is worked out later (until 2026-12-31 the keyboard was then lost)
    setOpen(o => (o && o.kind === kind && o.id === id && !o.into ? null : { kind, id, opener }))
  }
  // A window belongs to the board it was opened on. Customize goes with the member from board to board; on a page no board
  // stands for there is nothing to put a widget on, so it shows the boards.
  const place = showsPage ? 'page' : board.id
  const [placed, setPlaced] = useState(place)
  if (placed !== place) {
    setPlaced(place)
    if (open && !customizing) setOpen(null)
    else if (open?.kind === 'picker' && showsPage) setOpen({ kind: 'boards', opener: open.opener })
  }
  // A board or a page opens at its top, and on the way back where it was left.
  const shellRef = useOpensAt(showsPage ? here.pathname : board.id, { own: boards.read === true, leaving: !showsPage && pathOf(board) !== here.pathname })
  // A desktop board is always movable, as a Charts board is. On a tablet the member turns moving on first.
  const moving = tablet && boards.edit
  const movable = !phone && (!tablet || moving)
  // While its widgets are being chosen the board says it can be changed: a grip and a cross on every card.
  const edit = moving || (movable && open?.kind === 'picker' && customizing)
  // On a wide screen an open window stands beside the board, which makes room for it: nothing is covered.
  const beside = !phone && Boolean(open)
  const openWidget = open?.kind === 'widget' ? widgets.find(w => w.id === open.id) : null
  const look = lookOf(boards.settings)
  const jl = useJournalLook(boards.settings)
  const boardRef = useRef(null)
  const logRef = useRef(null)      // opens the menu of the bar's own Log trade, under another button
  // From a widget's own window: float it where it stands now, or go to its bar and move it with the arrow keys.
  const openCard = () => boardRef.current?.querySelector('section[data-focused]')
  const floatOpen = () => {
    const me = openCard()?.getBoundingClientRect(), b = boardRef.current?.querySelector('[data-testid="journal-board"]')?.getBoundingClientRect()
    api.floatWidget(open.id, me && b ? { fx: me.left - b.left + 24, fy: me.top - b.top + 24, fw: me.width, fh: me.height } : {})
  }
  const moveOpen = () => {
    const bar = openCard()?.querySelector('[data-mover]')
    close()
    requestAnimationFrame(() => bar?.focus())      // after the window has given the focus back to what opened it
  }
  // The builder closes the picker's view of things, so what it added is said on the page itself.
  const [built, setBuilt] = useState('')
  const auth = useContext(AuthContext)           // read optionally: no account, no kept draft, still a builder
  const navigate = useNavigate()
  const build = useBuildYourOwn({ api, board, uid: auth?.user?.id, navigate, onSaid: setBuilt })
  // The line about example numbers, and what comes before the board, stand from the first paint where they stood last
  // time: both are known only once data is in, and both used to push the whole board down when they came.
  const answered = drawn && !data.loading && !data.error
  const exampleKey = `example:${board.id}:${accountId || ''}`       // by board: one without such cards never says it
  useEffect(() => { if (answered) keepRoom(exampleKey, sample ? 1 : 0) }, [answered, sample, exampleKey])
  const examples = sample || (data.loading && !data.error && roomOf(exampleKey) > 0)
  const note = !drawn ? '' : built || (examples ? EXAMPLE_NOTE : '')
  const unread = data.error ? { what: THE_FIGURES, error: data.error, retry: data.refresh, stale: Object.keys(data.cards).length > 0 } : null
  const filterable = usesFilters(widgets), dated = usesDates(widgets)
  // A page of the Journal keeps its filter in its address, so what the bar shows of the board's goes along there: "All insights" opened from
  // a board of 90 days read all time. A board of the member's own for Insights has the filter already.
  const along = drawn && !boardFor(boards, 'insights') ? filterSearch({ range: dated ? view.range : 'all', scope: filterable ? view.scope : null }) : ''
  const rest = useMemo(() => ({ ...menu, items: menu.items.map(it => ({ ...it, run: el => it.run(el, along) })) }), [menu, along])
  const isToday = board.preset === 'today'
  const [leadRef, leadRoom, leadKnown] = useKeptRoom(`lead:${isToday ? 'today' : ''}:${accountId || ''}`)

  return (
    <div className={s.shell} ref={shellRef} data-testid="journal-workspace">
      <WorkspaceBar boards={boards} openId={showsPage ? null : board.id} api={api} onPick={go} open={open} show={show} onClose={close} view={view}
        filterable={filterable} dated={dated} note={note} noteHint={examples ? EXAMPLE_HINT : undefined}
        phone={phone} tablet={tablet} getBoard={drawn ? () => boardRef.current : null} menu={rest} moreRef={moreRef} logRef={logRef} />
      <div className={s.stage} data-beside={beside ? '' : undefined}>
        {drawn ? (
          <div ref={boardRef} className={s.page} data-jboard="" {...jl.attrs}>
            <div data-board-lead="" ref={leadRef} style={leadRoom ? { minHeight: leadRoom } : undefined}><Suspense fallback={null}><BoardLead accountId={accountId} today={isToday} unread={unread} onKnown={leadKnown} onLogTrade={e => logRef.current?.(e?.currentTarget)}
              offer={boards.settings.tidy === 2} onTake={api.takeStarters} onKeep={() => api.setSetting('tidy', 1)} /></Suspense></div>
            <JournalSettingsContext.Provider value={settings}><BoardChartContext.Provider value={chartLink}>
              <Suspense fallback={<div className={s.boardHold} role="status" aria-label="Loading your board" />}><DoorBody door={boardDoor} board={board} cards={data.cards} view={view} edit={edit} movable={movable} api={api} phone={phone} fit={phone ? false : tablet ? 'tall' : true}
                failure={data.error && !data.refreshing ? NOT_LOADED : null} gap={jl.gap} drill={look.drill}
                onSettings={(id, el) => setOpen(o => (o?.kind === 'widget' && o.id === id ? null : { kind: 'widget', id, opener: el }))}
                ghost={open?.kind === 'picker' && !open.into ? ghost : null} popped={openWindows} onPop={phone || tablet ? null : pop} onUnpop={unpop} onBlocked={refused}
                focusId={focusId || openWidget?.id} named={named}
                pageLook={{ attrs: jl.attrs, colours: jl.colours, pair: jl.pair }} /></Suspense>
            </BoardChartContext.Provider></JournalSettingsContext.Provider>
          </div>
        ) : <div className={s.pageHost} data-menus="theme" data-testid="journal-page" data-tone={alone || inNotebook ? undefined : ''}>{showsPage || section === 'notebook' ? page : null}</div>}
        <Toast message={said} tone="error" onDismiss={() => setSaid('')} />
        <WindowGuard open={open} onClose={close}>{open && (open.kind !== 'widget' || (openWidget && widgetDef(openWidget.type))) && (
          <DoorBoundary key={customizing ? 'customize' : open.kind} door={windows} fallback={retry => <WindowFailed onRetry={retry} onClose={close} opener={open.opener} />}>
            <Suspense fallback={null}>
              <DoorBody door={windows} open={open} onClose={close} onTab={kind => setOpen(o => (o ? { kind, opener: o.opener } : o))} boards={boards} board={board} api={api} dated={dated}
                card={openWidget ? explained(cardOf(data.cards, openWidget), openWidget) : null} widget={openWidget}
                look={jl.look} pair={jl.pair} onPair={(v) => { jl.setPair(v); api.setSetting('palette', undefined) }}
                onMove={tablet && drawn ? () => { api.setEdit(true); close() } : null} here={!showsPage} phone={phone} touch={phone || tablet} onBuild={build} onGhost={setGhost} onShow={showOnBoard} onPop={pop} popped={openWindows}
                onAddTab={openWidget ? () => setOpen({ kind: 'picker', into: openWidget.opts?.dock || openWidget.id, opener: open.opener }) : null} onFloat={floatOpen} onArrows={movable ? moveOpen : null} />
            </Suspense>
          </DoorBoundary>
        )}</WindowGuard>
      </div>
    </div>
  )
}
