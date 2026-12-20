// One journal board, drawn (boardModel.js holds the rules). Twelve columns that scroll with the page;
// widgets settle upward. Locked until Customize is on; then a widget's bar drags it, its corners
// resize it, and the arrow keys do both. On a phone it is one column in reading order with no
// dragging: a board is arranged on a bigger screen.
import { useMemo, useRef, useState } from 'react'
import GridLayout, { WidthProvider } from 'react-grid-layout'
import 'react-grid-layout/css/styles.css'
import { COLS, GAP, ROW_H, inOrder } from './boardModel'
import { TYPES, widgetDef, widgetIcon, widgetTitle, rangeLabel, RANGE_KEYS } from './widgetRegistry'
import UIcon from '../../../components/ui/UIcon'
import EngineWidget from './EngineWidget'
import { lookOf } from './widgetLook'
import { frameLook } from './widgetColours'
import PartWidget from './PartWidget'
import s from './Board.module.css'

const Grid = WidthProvider(GridLayout)
const KEY_DIRS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }
const MOVED = { left: 'moved left', right: 'moved right', up: 'moved up', down: 'moved down' }
const SIZED = { left: 'is narrower', right: 'is wider', up: 'is shorter', down: 'is taller' }
export const UNKNOWN_SENTENCE = 'This widget needs a newer version of the app. Reload to see it.'
export const EMPTY_BOARD = 'This board is empty.'
export const OWN_FILTERS = 'Uses its own filters'
// The board engine fills a widget with example numbers until the member has enough closed trades; the card says so.
export const EXAMPLE_TAG = 'Example numbers'
export const EXAMPLE_HINT = 'Example numbers. Yours replace them once you have enough closed trades.'

function WidgetFrame({ w, card, view, edit, api, onSettings, onSaid, phone, drill = true }) {
  const def = widgetDef(w.type)
  const title = widgetTitle(w)
  const own = RANGE_KEYS.includes(w.opts?.range) ? w.opts.range : null
  // The frame's own look (widgetLook.js). While customizing, the title bar is always there: it is the drag handle.
  const frame = lookOf(def?.part ? 'part' : 'number', w.opts)
  const bare = frame.head === false && !edit
  // Its own colours and layout (widgetColours.js): CSS variables on the card, data-dn-* for the shared look sheet.
  const ownLook = frameLook(w.opts)
  const onBarKey = (e) => {
    const dir = KEY_DIRS[e.key]
    if (!dir || e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    const ok = api.nudgeWidget(w.id, dir, e.shiftKey)
    onSaid(ok ? `${title} ${e.shiftKey ? SIZED[dir] : MOVED[dir]}.` : `${title} cannot ${e.shiftKey ? 'be resized' : 'move'} that way.`)
  }
  return (
    <section className={`${s.w} uct-frame`} aria-label={title} data-widget={w.type} data-testid="board-widget"
      data-head={bare ? 'off' : undefined} data-card={frame.card !== 'board' ? frame.card : undefined}
      style={ownLook.style} data-own-colours={ownLook.style ? '' : undefined} {...ownLook.attrs}>
      <header className={`${s.wHead} ${edit && !phone ? s.wBar : ''}`} data-uct-header=""
        {...(edit && !phone ? { tabIndex: 0, role: 'group', onKeyDown: onBarKey, 'aria-label': `${title} widget. Arrow keys move it, Shift and an arrow key resize it.` } : {})}>
        {edit && !phone && <span className={s.wGrip} aria-hidden="true">⋮⋮</span>}
        {/* The widget's glyph before its name, as on every Charts board widget (the name stays the heading). */}
        <span className={s.wIcon} aria-hidden="true" data-uct-icon=""><UIcon name={widgetIcon(def)} size={15} gold={false} /></span>
        <h3 className={s.wTitle}>{title}</h3>
        {own && <span className={s.wTag}>{rangeLabel(own)}</span>}
        {card?.payload?.sample === true && <span className={`${s.wTag} ${s.wSample}`} title={EXAMPLE_HINT} data-testid="example-tag">{EXAMPLE_TAG}</span>}
        {/* A piece of the Journal keeps its own filters: say so while the board's bar is narrowing the rest. A market
            widget reads the market, not the trades, so the bar has nothing to narrow there. */}
        {def?.part && !def.market && view.scope && <span className={s.wTag} data-testid="own-filters">{OWN_FILTERS}</span>}
        <span className={s.wSpace} />
        {/* The window controls: quiet, behind one hairline, the chart widgets' right-hand group. */}
        <span className={s.wCtrl}>
          {def && <button type="button" className={s.wBtn} aria-label={`Settings for ${title}`} onClick={(e) => onSettings(w.id, e.currentTarget)}><UIcon name="gear" size={14} gold={false} /></button>}
          {edit && <button type="button" className={s.wBtn} aria-label={`Remove ${title}`} onClick={() => api.removeWidget(w.id)}><UIcon name="x" size={13} gold={false} /></button>}
        </span>
      </header>
      <div className={s.wBody} data-chrome="body">
        {def?.part
          ? <PartWidget part={def.part} opts={w.opts || null} onOptsChange={next => api.setWidget(w.id, { opts: next || {} })} />
          : def
          ? <EngineWidget card={card} asked={def.ownRange && !view.scope ? null : view.scope} asTable={w.opts?.table === true} drillable={!edit && drill && w.opts?.drill !== false} look={def.look} title={title} opts={w.opts} />
          : <p className={s.wNote}>{UNKNOWN_SENTENCE}</p>}
      </div>
    </section>
  )
}

// `failure`: the sentence for a board whose one request failed; every widget without an answer says it.
export default function JournalBoard({ board, cards, view, edit, api, onSettings, phone = false, failure = null, gap = GAP, drill = true }) {
  const widgets = board.widgets
  const [said, setSaid] = useState('')
  const [nonce, setNonce] = useState(0)
  const dragging = useRef(false)
  const layout = useMemo(() => widgets.map(w => {
    const t = TYPES[w.type] || { minW: 2, minH: 2 }
    return { i: w.id, x: w.x, y: w.y, w: w.w, h: w.h, minW: t.minW, minH: t.minH, n: nonce }
  }), [widgets, nonce])
  // The grid proposes; the model accepts or the board is left as it was (the nonce hands the grid
  // the stored layout back when nothing changed).
  const onStop = (next) => {
    dragging.current = false
    if (!api.acceptLayout(next)) setNonce(n => n + 1)
  }
  const frame = w => <WidgetFrame w={w} card={cards[w.id] || (failure ? { message: failure } : undefined)} view={view} edit={edit} api={api} onSettings={onSettings} onSaid={setSaid} phone={phone} drill={drill} />
  if (!widgets.length) {
    return <div className={s.empty} data-testid="journal-board"><p>{EMPTY_BOARD}</p><p className={s.wSmall}>Add a widget, or start from a preset.</p></div>
  }
  if (phone) {
    return (
      <div className={s.stack} data-testid="journal-board" data-phone="">
        {inOrder(widgets).map(w => <div key={w.id} className={s.stackItem} style={{ minHeight: w.h * ROW_H }}>{frame(w)}</div>)}
      </div>
    )
  }
  return (
    <div className={s.board} data-edit={edit ? '' : undefined} data-testid="journal-board">
      {edit && <div className="sr-only" role="status" aria-live="polite" data-testid="board-said">{said}</div>}
      <Grid className={s.grid} layout={layout} cols={COLS} rowHeight={ROW_H} margin={[gap, gap]} containerPadding={[0, 0]}
        isDraggable={edit} isResizable={edit} compactType="vertical" useCSSTransforms={!edit}
        draggableHandle={`.${s.wBar}`} draggableCancel="button" resizeHandles={['se', 'sw']}
        onDragStart={() => { dragging.current = true }} onDragStop={onStop} onResizeStop={onStop}>
        {widgets.map(w => <div key={w.id} className={s.cell}>{frame(w)}</div>)}
      </Grid>
    </div>
  )
}
