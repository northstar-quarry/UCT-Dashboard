// One journal board, drawn (boardModel.js holds the rules). Twelve columns that scroll with the page;
// widgets settle upward. As on a Charts board, a widget's bar drags it and its corners resize it at any time
// (`movable`); "Move with the arrow keys" in its settings does both from the keyboard. On a tablet a finger on a bar is
// usually scrolling, so there the member turns moving on first (`edit`). On a phone it is one column in reading order
// with no dragging: a board is arranged on a bigger screen.
//
// As on a Charts board, one slot can hold several widgets as tabs, a widget can float over the board, and a widget
// can open in its own window (Charts' PopoutWindow: a portal, so it keeps this page's data and stops with it).
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import GridLayout from 'react-grid-layout'
import 'react-grid-layout/css/styles.css'
import { COLS, GAP, ROW_H, fitRowHeight, inOrder, isFloating, isPlaced, openSlot, openTab, pairsOf, rowsOf, tabsOf } from './boardModel'
import { TYPES, canLeave, cardOf, emptyOf, ownRangeOf, widgetDef, widgetTitle, rangeLabel, rowNameOf } from './widgetRegistry'
import UIcon from '../../../components/ui/UIcon'
import { OwnPage, useOwnPage } from '../../../components/mobile/ownPage'
import { useIsTouch } from '../../../hooks/useBreakpoint'
import EngineWidget from './EngineWidget'
import ResultsStrip from './ResultsStrip'
import { lookOf } from './widgetLook'
import { frameLook } from './widgetColours'
import PartWidget from './PartWidget'
import Guard from '../components/Guard'
import Toast from '../components/Toast'
import { OPENED_THERE } from './boardWords'
import MenuButton from './MenuButton'
import useKeptRoom from './keptRoom'
import useNamedPiece from './useNamedPiece'
import { watchSize } from '../lib/watchers'
import PopoutWindow from '../../charts/popout/PopoutWindow'
import { CardMenuContext } from '../lib/cardMenu'
import { CardColours } from '../lib/chartInk'
import { useThemeVersion } from '../../../lib/theme'
import s from './Board.module.css'

const KEY_DIRS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }
const MOVED = { left: 'moved left', right: 'moved right', up: 'moved up', down: 'moved down' }
const SIZED = { left: 'is narrower', right: 'is wider', up: 'is shorter', down: 'is taller' }
export const UNKNOWN_SENTENCE = 'This widget needs a newer version of the app. Reload to see it.'
export const EMPTY_BOARD = 'This board is empty.'
export const OWN_FILTERS = 'Not filtered'
export const OWN_FILTERS_HINT = 'This widget shows everything: the filters above do not narrow it.'
// The board engine fills a widget with example numbers until the member has enough closed trades; the card says so.
export const EXAMPLE_TAG = 'Example numbers'
export { EXAMPLE_HINT } from './boardWords'
export const POPPED_NOTE = 'Showing in its own window.'
// After a reload: a browser opens a window only on a click, so the member is asked.
export const WAS_POPPED_NOTE = 'This was open in its own window.'
export const GHOST_ID = '__ghost'
export const GHOST_REST_MS = 250
const GLIDE_MS = 260      // a little over the grid's own 200 ms

// The tabs of one slot: open one by click, rename one by double-click (Charts' widget tabs). They are names and nothing
// else, also while the board is being customized: the card's own menu adds a tab and takes one out.
function TabStrip({ tabs, open, api, edit, hostId }) {
  const [naming, setNaming] = useState(null)
  const [draft, setDraft] = useState('')
  const done = (save) => {
    if (save && naming) api.setWidget(naming, { title: draft.trim() })
    setNaming(null)
  }
  return (
    <div className={s.wTabs} role="tablist" aria-label="Tabs in this slot">
      {tabs.map((t) => {
        const name = widgetTitle(t)
        if (naming === t.id) {
          return (
            <input key={t.id} className={`${s.input} ${s.wTabName}`} value={draft} maxLength={60} aria-label="Tab name" autoFocus
              onChange={e => setDraft(e.target.value)} onBlur={() => done(true)}
              onKeyDown={(e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') { e.stopPropagation(); done(false) } }} />
          )
        }
        return (
          <span key={t.id} className={s.wTabWrap}>
            <button type="button" role="tab" className={s.wTab} aria-selected={t.id === open.id} title={edit ? 'Double-click to rename' : name}
              onClick={(e) => { e.currentTarget.scrollIntoView?.({ inline: 'nearest', block: 'nearest' }); api.pickTab(hostId, t.id) }} onDoubleClick={() => { setDraft(t.title || name); setNaming(t.id) }}>{name}</button>
          </span>
        )
      })}
    </div>
  )
}

/** The app is in one of its light themes (styles/appThemes.js writes it on the page). */
const appIsLight = () => document.documentElement.getAttribute('data-theme') === 'light'

// `slot`: { host, tabs } when this frame shows a grid slot; `floating`: the floating box's drag and close.
function WidgetFrame({ w, card, failure = null, hush = false, view, edit, movable = false, api, onSettings, onSaid, phone, drill = true, slot = null, slim = false, onPop, popped = false, onUnpop, floating = null, focused = false, named = null, pageLook = null }) {
  const def = widgetDef(w.type)
  const title = widgetTitle(w)
  const me = useRef(null)
  useNamedPiece(me, named)
  const own = ownRangeOf(w)
  // The board's filters for a piece of the Journal that follows them, with this widget's own range when it has one.
  const { setFilter, clearFilters } = api
  const partFilters = useMemo(() => (def?.follows ? { view: own ? { ...view, range: own } : view, set: setFilter, clear: clearFilters } : null),
    [def, own, view, setFilter, clearFilters])
  // The frame's own look (widgetLook.js). While moving on a tablet the title bar is always there: it is the drag handle.
  const frame = lookOf(def?.part ? 'part' : 'number', w.opts)
  const tabbed = slot && slot.tabs.length > 1
  // On a phone its buttons are always out and there is no spare room beside the content: they lay over the figures.
  const bare = frame.head === false && !edit && !tabbed && !floating && !phone
  // Its own colours and layout (widgetColours.js): CSS variables on the card, data-dn-* for the shared look sheet.
  const boardColours = pageLook?.colours, pair = pageLook?.pair, filled = frame.card !== 'outlined' && frame.card !== 'bare'
  const ownLook = useMemo(() => frameLook(w.opts, { board: boardColours, filled, pair }), [w.opts, boardColours, filled, pair])
  const grip = movable && !phone && !floating
  const isChart = def?.chart === true
  // A chart draws the title row itself, with this widget's controls in it, once it is on screen (JournalChart.jsx).
  const [chartUp, setChartUp] = useState(false)
  const [partItems, setPartItems] = useState(null)       // what the piece inside adds to the card's menu (lib/cardMenu.js)
  const keepOpts = useCallback(next => api.setWidget(w.id, { opts: next || {} }), [api, w.id])
  // On every touch screen it is the chart Charts itself has there: the other one's row of drawing tools lay over the day's prices and
  // under the chart's own "⋯" on a tablet.
  const byFinger = useIsTouch() || phone
  const holds = isChart && !tabbed && !floating && !byFinger && !popped
  const inChart = holds && chartUp
  // A chart's title row and its company panel are drawn by Charts' rules for a light page (`[data-theme='light']`), which read
  // the page's colours. On a card with colours of its own the page is that card, so the card says it is one: the row's ground
  // was the card's and its words the app's, dark on dark wherever the two are opposites. By finger the chart is all the card's.
  useThemeVersion()
  const lightPage = isChart && !byFinger && Boolean(ownLook.style) && (ownLook.style.colorScheme === 'light' || appIsLight())
  const onBarKey = (e) => {
    const dir = KEY_DIRS[e.key]
    if (!dir || e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    const id = slot ? slot.host.id : w.id
    const ok = api.nudgeWidget(id, dir, e.shiftKey)
    onSaid(ok ? `${title} ${e.shiftKey ? SIZED[dir] : MOVED[dir]}.` : `${title} cannot ${e.shiftKey ? 'be resized' : 'move'} that way.`)
  }
  const mover = grip ? { tabIndex: edit ? 0 : -1, role: 'group', 'data-mover': '', onKeyDown: onBarKey, 'aria-label': `${title} widget. Arrow keys move it, Shift and an arrow key resize it.` } : {}
  // One button holds what a widget can do, in words: the choices of the piece in it, its settings, and taking it off the
  // board. Where it stands (a tab, floating, a window of its own) is a page of its settings. At rest a card shows its name
  // and its figures and nothing else: the button comes with the pointer or the keyboard, and is always out where there is no pointer.
  // In a window of its own (no `onSettings`) it holds the choices of the piece alone: the rest is done on the board.
  const controls = (
    <span className={s.wCtrl}>
      {floating && <button type="button" className={s.wBtn} aria-label={`Put ${title} back on the board`} title="Put it back on the board" onClick={() => api.dropFloat(w.id)}><UIcon name="collapse" size={15} gold={false} /></button>}
      <MenuButton label={`Options for ${title}`} menuLabel={title} title="Options" items={!onSettings ? partItems || [] : [
        ...(partItems || []),
        def && { label: 'Settings', line: Boolean(partItems?.length), name: `Settings for ${title}`, icon: 'sliders', run: el => onSettings(w.id, el) },
        !edit && { label: 'Remove from the board', name: `Remove ${title} from the board`, icon: 'trash', run: () => api.removeWidget(w.id), danger: true, line: true },
      ].filter(Boolean)} />
      {edit && <button type="button" className={s.wBtn} aria-label={`Remove ${title}`} title="Remove" onClick={() => api.removeWidget(w.id)}><UIcon name="x" size={14} gold={false} /></button>}
    </span>
  )
  const chartChrome = !isChart ? null : holds
    ? { left: <span className={s.chartMover} {...mover}><h3 className="sr-only">{title}</h3></span>, right: controls, dragHandleClass: grip ? s.wBar : 'uct-chart-still', onUp: setChartUp }
    : { left: null, right: null, dragHandleClass: 'uct-chart-still', onUp: setChartUp }
  return (
    <section ref={me} className={`${s.w} uct-frame`} aria-label={title} data-widget={w.type} data-testid="board-widget" data-menus={isChart ? undefined : 'theme'}
      data-head={bare ? 'off' : undefined} data-card={frame.card !== 'board' ? frame.card : undefined} data-focused={focused ? '' : undefined}
      data-slim={slim ? '' : undefined} data-chart={isChart ? '' : undefined} data-in-chart={inChart ? '' : undefined} data-holds={holds && !chartUp ? '' : undefined}
      data-floating={floating ? '' : undefined} data-tabbed={tabbed ? '' : undefined}
      style={ownLook.style} data-own-colours={ownLook.style ? '' : undefined} data-theme={lightPage ? 'light' : undefined} {...ownLook.attrs}>
      {!inChart && <header className={`${s.wHead} ${grip ? s.wBar : ''} ${floating ? s.wFloatBar : ''}`} data-uct-header=""
        {...mover}
        {...(floating ? { onPointerDown: floating.onGrab } : {})}>
        {((grip && (edit || bare)) || floating) && <span className={s.wGrip} aria-hidden="true">⋮⋮</span>}
        {tabbed
          ? <><h3 className="sr-only">{title}</h3><TabStrip tabs={slot.tabs} open={w} api={api} edit={edit && !phone} hostId={slot.host.id} /></>
          : <h3 className={s.wTitle}>{title}</h3>}
        {own && <span className={s.wTag}>{rangeLabel(own)}</span>}
        {(def?.unfiltered ? view.scope : def?.openNow && (view.scope?.mistakes?.length || view.scope?.emotions?.length)) && <span className={s.wTag} data-testid="own-filters" title={OWN_FILTERS_HINT}>{OWN_FILTERS}</span>}
        <span className={s.wSpace} />
        {controls}
      </header>}
      {/* a canvas chart inside reads the card's colours from here: it cannot read the card's stylesheet */}
      <CardColours.Provider value={ownLook.style || null}>
      <CardMenuContext.Provider value={setPartItems}>
      <div className={s.wBody} data-chrome="body">
        <Guard name={title} resetKey={def?.part ? partFilters : card}>
        {popped
          ? <div className={s.wPopped} data-testid="popped"><p className={s.wNote}>{POPPED_NOTE}</p><button type="button" className={s.quiet} onClick={() => onUnpop(w.id)}>Bring it back</button></div>
          : w.opts?.pop === true && onPop && !phone && canLeave(w.type)
          ? <div className={s.wPopped} data-testid="was-popped"><p className={s.wNote}>{WAS_POPPED_NOTE}</p>
              <span><button type="button" className={s.quiet} onClick={() => onPop(w.id)}>Open it again</button>
                <button type="button" className={s.quiet} onClick={() => onUnpop(w.id)}>Keep it here</button></span></div>
          : def?.part
          ? <PartWidget part={def.part} id={w.id} chrome={chartChrome} phone={isChart ? byFinger : phone} filters={partFilters} opts={w.opts || null} onOptsChange={keepOpts} />
          : def?.strip
          ? <ResultsStrip widget={w} card={card} grows={phone} failure={failure} hush={hush} asked={view.scope || null} drillable={!edit && drill && w.opts?.drill !== false} />
          : def
          ? <EngineWidget card={card} hush={hush} asked={def.ownRange && !view.scope ? null : view.scope} asTable={w.opts?.table === true} drillable={!edit && drill && w.opts?.drill !== false} look={def.look} keep={def.keep || null} rowName={rowNameOf(def)} symbols={def.plan?.split?.by === 'symbol' || def.plan?.view?.type === 'list'} title={title} opts={w.opts} waits={def.look ? 'chart' : def.plan?.view?.type || 'number'} />
          : <p className={s.wNote}>{UNKNOWN_SENTENCE}</p>}
        </Guard>
      </div>
      </CardMenuContext.Provider>
      </CardColours.Provider>
      {floating && <span className={s.wFloatSize} aria-hidden="true" onPointerDown={floating.onSize} />}
    </section>
  )
}

// A widget floating over the board. The gesture writes the box's style directly and commits once, on release, so
// nothing re-renders while it moves (Charts' FloatingWidgetPanel learned this the hard way).
function FloatingFrame({ w, api, children }) {
  const o = w.opts
  const begin = (kind, e) => {
    if (kind === 'move' && e.target.closest('button, input, [role="tab"]')) return
    const el = e.currentTarget.closest('[data-testid="floating-widget"]')
    if (!el || e.button !== 0) return
    e.preventDefault()
    const start = { x: e.clientX, y: e.clientY, fx: el.offsetLeft, fy: el.offsetTop, fw: el.offsetWidth, fh: el.offsetHeight }
    let box = null
    const move = (ev) => {
      const dx = ev.clientX - start.x
      const dy = ev.clientY - start.y
      box = kind === 'move'
        ? { fx: Math.max(0, start.fx + dx), fy: Math.max(0, start.fy + dy) }
        : { fw: Math.max(240, start.fw + dx), fh: Math.max(160, start.fh + dy) }
      if (box.fx !== undefined) { el.style.left = `${box.fx}px`; el.style.top = `${box.fy}px` } else { el.style.width = `${box.fw}px`; el.style.height = `${box.fh}px` }
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      if (box) api.moveFloat(w.id, box)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  return (
    <div className={s.floatBox} data-testid="floating-widget" style={{ left: o.fx, top: o.fy, width: o.fw, height: o.fh }}>
      {children({ onGrab: e => begin('move', e), onSize: e => begin('size', e) })}
    </div>
  )
}

// How much of the page is above an element, however far the page (or the panel that scrolls it) is scrolled.
function topOf(el) {
  let up = el.parentElement
  while (up && up !== document.body && !(/auto|scroll/.test(getComputedStyle(up).overflowY) && up.scrollHeight > up.clientHeight)) up = up.parentElement
  return el.getBoundingClientRect().top + (up && up !== document.body ? up.scrollTop : window.scrollY)
}
// `fit`: a board short enough for the screen fills it exactly, as a Charts board does (boardModel.fitRowHeight). A
// longer one keeps the ordinary row and the page scrolls. Measured before paint, and again when the window changes.
// 'tall' (a tablet) only ever grows the rows, so nothing gets too small for a finger, and stops above the app's own bar
// at the foot. While the keyboard is up the board keeps its size.
// `boardId`: another board may bring its own line above it (BoardLead.jsx), so the room is read again as it opens.
function useRowHeight(ref, fit, rows, gap, boardId) {
  const [height, setHeight] = useState(ROW_H)
  useLayoutEffect(() => {
    const el = ref.current
    if (!fit || !el) return undefined
    const tall = fit === 'tall'
    const measure = () => {
      if (tall && document.documentElement.hasAttribute('data-keyboard-open')) return
      const bar = tall ? document.querySelector('[data-app-tabbar]')?.offsetHeight || 0 : 0
      // The page keeps a gutter of its own under the board: leaving less made every full-screen board a few px too tall,
      // so the wheel nudged the whole page.
      const page = el.closest('[data-boards]')
      const foot = Math.max(gap, (page && parseFloat(getComputedStyle(page).paddingBottom)) || 0)
      setHeight(fitRowHeight(window.innerHeight - bar - topOf(el) - foot, rows, gap, tall ? ROW_H : 0))
    }
    measure()
    window.addEventListener('resize', measure)
    // What is above the board comes and goes (the line that says what it is filtered to, a first-steps card) and
    // moves the board with it. Applied inside the observer's own frame, so the board is never painted at the old size.
    const stop = watchSize([...document.querySelectorAll('[data-journal-bar], [data-board-lead]')], () => flushSync(measure))
    return () => { window.removeEventListener('resize', measure); stop() }
  }, [ref, fit, rows, gap, boardId])
  return fit ? height : ROW_H
}

// The board's width, read before the first paint and again in the same frame as any change of it (a window opening
// beside the board, the browser resized). The grid's own WidthProvider draws one frame at a guess of 1280 px first.
const GUESS_W = 1280
function useBoardWidth(ref, there) {
  const [width, setWidth] = useState(GUESS_W)
  useLayoutEffect(() => {
    const el = ref.current
    if (!there || !el) return undefined
    const measure = () => { if (el.clientWidth) setWidth(el.clientWidth) }
    measure()
    return watchSize(el, () => flushSync(measure))
  }, [ref, there])
  return width
}

// On a phone a widget is as tall as what it says; only a drawing needs room given to it.
const DRAWN = new Set(['bar', 'line', 'scatter', 'heat'])
const phoneRoom = (w, shown = w) => { const d = widgetDef(shown.type); return d?.look || DRAWN.has(d?.plan?.view?.type) ? Math.min(w.h, 7) * ROW_H : 0 }
// What a page's part starts from on a device that has not shown it yet (`phoneFirst`, parts.js), so what is under it is not pushed down
// from its small wait. Once it has its data it is as tall as what it says, like every other.
const phoneFirst = w => widgetDef(w.type)?.phoneFirst || 0

// A tile that says one figure is a third of a line on a phone: two of them share a row there.
const isTile = w => w.w <= 3 && widgetDef(w.type)?.plan?.view?.type === 'number'

// One card of a phone's column. It holds the room it took last time, so the cards under it are where they will stay.
function StackItem({ id, room, first, half = false, children }) {
  const [ref, held] = useKeptRoom(id, first)
  return <div ref={ref} className={s.stackItem} data-half={half ? '' : undefined} style={{ minHeight: Math.max(held, room) || undefined }}>{children}</div>
}

// The page of a widget's own window, in the look of the board. What the widget opens (a form, a question, a message) is drawn on it too,
// so the page stands before the widget does: from its first draw on, a widget knows which window it is in.
function OwnWindow({ look, children }) {
  const [el, setEl] = useState(null)
  return (
    <div ref={setEl} className={`${s.page} ${s.popPage}`} data-jboard="" data-own-page="" {...(look || {})}>
      {el && <OwnPage.Provider value={el.ownerDocument}>{children}<OpenedThere /></OwnPage.Provider>}
    </div>
  )
}

// What a press in there opened on the page itself, perhaps on another screen, is said where it was pressed: it would seem to do nothing.
const OPENED = '[role="dialog"], [role="menu"], [role="listbox"]'
function OpenedThere() {
  const page = useOwnPage()
  const [times, setTimes] = useState(0)
  const done = useCallback(() => setTimes(0), [])
  useEffect(() => {
    let at = 0
    const pressed = () => { at = Date.now() }
    const seen = new MutationObserver((changes) => {
      if (Date.now() - at > 3000 || !changes.some(c => [...c.addedNodes].some(n => n.matches?.(OPENED) || n.querySelector?.(OPENED)))) return
      at = 0
      setTimes(t => t + 1)
    })
    for (const what of ['pointerdown', 'click']) page.addEventListener(what, pressed, true)
    seen.observe(document.body, { childList: true })
    return () => { seen.disconnect(); for (const what of ['pointerdown', 'click']) page.removeEventListener(what, pressed, true) }
  }, [page])
  return times > 0 ? <Toast key={times} message={OPENED_THERE} onDismiss={done} /> : null
}

// `failure`: the sentence for a board whose one request failed; every widget without an answer says it.
// `ghost`: { w, h } of a widget about to be added, drawn where it will land. `popped`: ids open in their own window. `named`: the widget
// the page's address asks for (useBoardAddress.js).
export default function JournalBoard({ board, cards, view, edit = false, movable = edit, api, onSettings, phone = false, failure = null, gap = GAP, drill = true,
  ghost = null, fit = false, popped = null, onPop = null, onUnpop = null, onBlocked = null, focusId = null, named = null, pageLook = null }) {
  const widgets = board.widgets
  const placed = useMemo(() => widgets.filter(isPlaced), [widgets])
  const floats = useMemo(() => widgets.filter(isFloating), [widgets])
  const [said, setSaid] = useState('')
  const [nonce, setNonce] = useState(0)
  const boardRef = useRef(null)
  const touch = useIsTouch()
  const rowHeight = useRowHeight(boardRef, fit, rowsOf(widgets), gap, board.id)
  const width = useBoardWidth(boardRef, !phone && widgets.length > 0)
  const slot = ghost ? openSlot(placed, Math.min(ghost.w, COLS), ghost.h) : null
  // Where the ghost lands may be below the fold (a wide widget goes under everything). After a short rest on a row,
  // so running the pointer down the picker does not jerk the page, the board scrolls just enough to show it.
  const ghostKey = slot ? `${slot.x}:${slot.y}:${ghost.w}:${ghost.h}` : ''
  useEffect(() => {
    if (!ghostKey) return undefined
    const t = setTimeout(() => {
      const el = boardRef.current?.querySelector('[data-testid="ghost"]')
      const r = el?.getBoundingClientRect()
      if (r && (r.top < 0 || r.bottom > window.innerHeight)) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }, GHOST_REST_MS)
    return () => clearTimeout(t)
  }, [ghostKey])
  // Nine empty widgets do not each explain it: the first in reading order says why, the rest that there is nothing.
  const hushed = useMemo(() => {
    const said = new Set()
    const out = new Set()
    for (const w of inOrder(placed)) {
      const why = emptyOf(cardOf(cards, openTab(widgets, w.id) || w))
      if (!why) continue
      if (said.has(why)) out.add((openTab(widgets, w.id) || w).id)
      said.add(why)
    }
    return out
  }, [placed, widgets, cards])
  // Drawn fresh each render (the grid compares layouts by value).
  const layout = (() => {
    const out = placed.map(w => {
      const t = TYPES[w.type] || { minW: 2, minH: 2 }
      return { i: w.id, x: w.x, y: w.y, w: w.w, h: w.h, minW: t.minW, minH: t.minH, n: nonce }
    })
    if (slot) out.push({ i: GHOST_ID, x: slot.x, y: slot.y, w: Math.min(ghost.w, COLS), h: ghost.h, static: true })
    return out
  })()
  // Widgets glide only when the member moved something (a drag, the arrow keys, one added or removed). A board that is
  // opening, or refitting to the window, is simply where it is: nothing slides into place.
  const glide = () => {
    const el = boardRef.current
    if (!el) return
    el.dataset.glide = ''
    clearTimeout(gliding.current)
    gliding.current = setTimeout(() => { delete el.dataset.glide }, GLIDE_MS)
  }
  const gliding = useRef(0)
  const arranged = placed.map(w => `${w.id}:${w.x},${w.y},${w.w},${w.h}`).join('|')
  const last = useRef({ id: board.id, arranged })
  useLayoutEffect(() => {
    if (last.current.id === board.id && last.current.arranged !== arranged) glide()
    last.current = { id: board.id, arranged }
  }, [board.id, arranged])
  useEffect(() => () => clearTimeout(gliding.current), [])
  // The grid proposes; the model accepts or the board is left as it was (the nonce hands the grid
  // the stored layout back when nothing changed). The ghost is never part of a proposal.
  const onStop = (next) => {
    glide()
    if (!api.acceptLayout(next.filter(b => b.i !== GHOST_ID))) setNonce(n => n + 1)
  }
  // While one is held the others make room for it, however long the hold is.
  const hold = () => { clearTimeout(gliding.current); if (boardRef.current) boardRef.current.dataset.glide = '' }
  const isPopped = id => Boolean(popped && popped.has(id))
  const frame = (w, extra = {}) => {
    const tabs = extra.floating ? null : tabsOf(widgets, w.id)
    const shown = extra.floating ? w : openTab(widgets, w.id) || w
    return (
      <WidgetFrame w={shown} card={cardOf(cards, shown) || (failure ? { message: failure } : undefined)} failure={failure} hush={hushed.has(shown.id)} view={view} edit={edit} movable={movable} api={api}
        onSettings={onSettings} onSaid={setSaid} phone={phone} drill={drill} slot={tabs ? { host: w, tabs } : null}
        onPop={onPop} popped={isPopped(shown.id)} onUnpop={onUnpop} focused={focusId === shown.id || focusId === w.id} named={named?.id === shown.id ? named.key : null} slim={touch && !phone && w.w <= 4} pageLook={pageLook} {...extra} />
    )
  }
  // Each popped widget, in its own window: the same frame, the page's look around it.
  const windows = !popped ? null : [...popped].map((id) => {
    const w = widgets.find(x => x.id === id)
    if (!w) return null
    return (
      <PopoutWindow key={id} title={widgetTitle(w)} width={Math.max(480, w.w * 90)} height={Math.max(360, w.h * ROW_H + 80)}
        windowName={`uct-journal-${id}`} asOpener onClose={() => onUnpop?.(id)} onBlocked={() => (onBlocked || onUnpop)?.(id)}>
        <OwnWindow look={pageLook?.attrs}>
          {/* No settings in the window: they and the placement live on the board, where changes show too. */}
          <WidgetFrame w={w} card={cardOf(cards, w)} failure={failure} view={view} edit={false} api={api} onSettings={null} onSaid={() => {}} phone={false} drill={drill} pageLook={pageLook} />
        </OwnWindow>
      </PopoutWindow>
    )
  })
  if (!widgets.length) {
    return <div className={s.empty} data-testid="journal-board"><p>{EMPTY_BOARD}</p><p className={s.wSmall}>Add a widget, or start from a preset.</p></div>
  }
  if (phone) {
    // One column in reading order, small tiles two to a row; a floating widget follows the grid.
    const column = [...inOrder(placed), ...floats]
    const halves = pairsOf(column, w => isTile(openTab(widgets, w.id) || w))
    return (
      <div className={s.stack} data-testid="journal-board" data-phone="">
        {column.map(w => { const on = openTab(widgets, w.id) || w, half = halves.has(w.id); return <StackItem key={w.id} id={`card:${on.id}`} room={phoneRoom(w, on)} first={phoneFirst(on)} half={half}>{frame(w, { slim: half })}</StackItem> })}
      </div>
    )
  }
  return (
    <div ref={boardRef} className={s.board} data-edit={edit ? '' : undefined} data-testid="journal-board">
      {movable && <div className="sr-only" role="status" aria-live="polite" data-testid="board-said">{said}</div>}
      <GridLayout className={s.grid} width={width} layout={layout} cols={COLS} rowHeight={rowHeight} margin={[gap, gap]} containerPadding={[0, 0]}
        isDraggable={movable} isResizable={movable} compactType="vertical"
        useCSSTransforms={false} /* as on Charts: a transform blurs a chart's canvas under fractional display scaling */
        draggableHandle={`.${s.wBar}`} draggableCancel="button, input, a, select, [role='tab'], .charts-no-drag" resizeHandles={['se', 'sw']}
        onDragStart={hold} onResizeStart={hold} onDragStop={onStop} onResizeStop={onStop}>
        {placed.map(w => <div key={w.id} className={s.cell}>{frame(w)}</div>)}
        {slot && <div key={GHOST_ID} className={s.ghost} data-testid="ghost" aria-hidden="true"><span>It goes here</span></div>}
      </GridLayout>
      {floats.map(w => (
        <FloatingFrame key={w.id} w={w} api={api}>{g => frame(w, { floating: g })}</FloatingFrame>
      ))}
      {windows}
    </div>
  )
}
