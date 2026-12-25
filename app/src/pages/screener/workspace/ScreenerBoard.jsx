// One board: the Charts board's grid, frame and rules, holding Charts widgets and the Screener's own.
//
// What a member can do to a widget is what they can do on /charts, by the same code: drag it by its
// header (nothing else moves until the drop, then the others re-tile around it: repackAroundMoved.js),
// size it from any edge or corner (boardResize.js), close it (nothing else moves), merge the board and
// drag its seams (mergedSeams.js), tab it or pop it out (WidgetHost).
//
// It must never import the Charts workspace module (workspaceLoad.rail.test.js): that is the whole
// Charts page, with the Agent in it.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import GridLayout from 'react-grid-layout'
import 'react-grid-layout/css/styles.css'
import WidgetHost from '../../charts/WidgetHost'
import { useWorkspace } from '../../charts/WorkspaceContext'
import MergedSeamOverlay from '../../charts/MergedSeamOverlay'
import { computeSeams, freeEdges } from '../../charts/mergedSeams'
import { CUSTOM_RESIZE_HANDLES, useBoardResize } from '../../charts/boardResize'
import { BODY_PAD, computeRowHeight } from '../../charts/rowHeight'
import { ChartHostOverlayContext } from '../../charts/widgets/chartHostOverlay'
import UIcon from '../../../components/ui/UIcon'
import styles from '../../charts/ChartsWorkspace.module.css'
import usePivotLines from '../focus/usePivotLines'
import AddGhost from './AddGhost'
import { COLS, ROWS } from './boardModel'
import { useBus, useScreenerBoard } from './screenBus'
import { TYPES, typeName } from './widgetTypes'
import { isArrow, nudge, saidOf, stepFrom } from './boardKeys'
import css from './Workspace.module.css'

const NONE = []
const CHART = '[role="region"][aria-label$="price chart"]' // chart/pane/ChartPane.jsx
const inFront = w => w.wtabs?.[(w.activeWtab || 0) - 1] || w // the tab that is
const minWFor = type => TYPES[type]?.minW || 2
const minHFor = type => TYPES[type]?.minH || 3

// What a chart here draws besides its own: the selected stock's pivot, when the chart is on that stock.
// `symbolDebounceMs: 0`: the next stocks are already in memory. `newsPeek`: stepping down a list must
// not start an AI write-up per stock.
function Hosted({ color, children }) {
  const { bus } = useScreenerBoard()
  const row = useBus(bus, b => b.get(b.lead(color))?.row || null)
  const structures = useBus(bus, b => b.get(b.lead(color))?.structures || null)
  const lines = usePivotLines(row, structures)
  const ticker = row?.ticker || null
  const overlay = useMemo(() => ({
    priceLinesFor: shown => (shown && shown === ticker && lines.length ? lines : null),
    symbolDebounceMs: 0, newsPeek: true,
  }), [ticker, lines])
  return <ChartHostOverlayContext.Provider value={overlay}>{children}</ChartHostOverlayContext.Provider>
}

// `acts`: { onRemove, onColor, onOpts, onReplace, onPopOut }, each taking the widget's id; stable.
export const BoardWidget = memo(function BoardWidget({ widget: w, acts, onMax, ...frame }) {
  const calls = useMemo(() => ({
    onRemove: () => acts.onRemove(w.id),
    onColorChange: c => acts.onColor(w.id, c),
    onOptsChange: opts => acts.onOpts(w.id, opts),
    onPopOut: () => acts.onPopOut(w.id),
    onMaximize: e => onMax(w.id, e),
  }), [acts, w.id, onMax])
  const { inGrid = false, ...rest } = frame
  return (
    <Hosted color={w.color}>
      <WidgetHost widget={w} uctFrame integratedChartHeader={inGrid} onRemove={calls.onRemove} onColorChange={calls.onColorChange}
        onOptsChange={calls.onOptsChange} onReplaceWidget={acts.onReplace}
        onPopOut={inGrid ? calls.onPopOut : undefined} onMaximize={onMax && inFront(w).type === 'chart' ? calls.onMaximize : undefined} {...rest} />
    </Hosted>
  )
})

/** `widgets`: every widget of the board. `away`: the ids of those in windows of their own: not drawn here, and their places
 *  are kept, so a widget resized beside one still makes a whole board. */
export default function ScreenerBoard({ widgets: stored, away = NONE, api, acts, gap, merged, body, onAdd, onDescribe = null, pending = null, setPending, onPlace }) {
  // Measured before the first paint, so the board is drawn once, at its size. `body` is the element that
  // holds the board, handed in once it exists: a parent's ref is still empty when this effect first runs.
  const [size, setSize] = useState(null)
  useLayoutEffect(() => {
    const el = body
    const pad = merged ? 0 : BODY_PAD
    const read = () => setSize(s => {
      const next = { width: el.clientWidth - pad * 2, rowHeight: computeRowHeight(el.clientHeight, merged, gap) }
      return s && s.width === next.width && s.rowHeight === next.rowHeight ? s : next
    })
    read()
    const View = el.ownerDocument.defaultView
    if (!View?.ResizeObserver) return undefined
    const ro = new View.ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [body, merged, gap])

  const [seam, setSeam] = useState(null) // the board as a seam is being dragged; saved once, on release
  const widgets = seam || stored
  const latest = useRef(stored)
  useLayoutEffect(() => { latest.current = stored })
  const { startResize, resizingId } = useBoardResize({ getWidgets: () => latest.current, onCommit: api.acceptBoxes, gap: merged ? 0 : gap, defs: TYPES })
  const seams = useMemo(() => (merged ? computeSeams(widgets, COLS, ROWS) : null), [merged, widgets])
  // The grid compares the layout it is given by value: a drop that changed nothing needs a new one, or
  // the widget stays where it was let go.
  const [nonce, setNonce] = useState(0)
  const drawn = useMemo(() => (away.length ? widgets.filter(w => !away.includes(w.id)) : widgets), [widgets, away])
  // One chart over the whole board (the others stay as they are behind it) until its button is pressed again, or a widget
  // comes or goes. Pressed with the pointer, the chart has the keyboard next, so Space goes on to the next stock.
  const [max, setMax] = useState(null)
  const maxId = max && max.of === stored.length && !pending && drawn.some(w => w.id === max.id) ? max.id : null
  const boardNow = useRef(null)
  useLayoutEffect(() => { boardNow.current = { maxId, of: stored.length } })
  const onMax = useCallback((id, e) => {
    const { maxId: was, of } = boardNow.current
    setMax(was === id ? null : { id, of })
    if (e?.detail > 0) e.currentTarget?.closest?.('[data-widget-id]')?.querySelector(CHART)?.focus({ preventScroll: true })
  }, [])
  const { bus } = useScreenerBoard(), { activeWatchlistRef } = useWorkspace()
  useEffect(() => {
    // After the chart's own listeners, which are on the document: a drawing that is selected takes the arrows.
    const key = e => {
      const to = stepFrom(e, bus, activeWatchlistRef?.current ?? null)
      if (!to) return
      e.preventDefault()
      if (activeWatchlistRef) activeWatchlistRef.current = to.id
      to.list.acts.step(to.by)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [bus, activeWatchlistRef])
  const layout = useMemo(() => drawn.map(w => {
    const free = seams && freeEdges(seams, w)
    return { i: w.id, x: w.x, y: w.y, w: w.w, h: w.h, minW: minWFor(w.type), minH: minHFor(w.type), n: nonce,
      ...(maxId ? { isDraggable: false } : free && free.n && free.e && free.s && free.w ? { isDraggable: true } : {}) }
  }), [drawn, seams, nonce, maxId])
  const onDrop = (_layout, _was, item) => {
    if (item && !api.dropWidget(item.i, { x: item.x, y: item.y, w: item.w, h: item.h })) setNonce(n => n + 1)
  }

  // The keyboard's way to what a drag does: a button at each widget, seen only when Tab reaches it.
  const [said, setSaid] = useState('')
  const onMoverKey = (e, w) => {
    if (!isArrow(e.key) || e.ctrlKey || e.metaKey || e.altKey) return
    e.preventDefault()
    e.stopPropagation() // a list on the board takes the arrow keys from anywhere on the page
    const next = nudge(widgets, w.id, e.key, e.shiftKey, TYPES)
    const done = !!next && api.acceptBoxes(next)
    setSaid(`${typeName(w.type)} ${done ? saidOf(e.key, e.shiftKey) : `cannot ${e.shiftKey ? 'be resized' : 'move'} that way`}.`)
  }

  return (
    <>
      <span className="sr-only" role="status" data-testid="board-said">{said}</span>
      {size && size.width > 0 && (
        <GridLayout className={`layout${resizingId ? ' charts-resizing' : ''}${maxId ? ' charts-has-max' : ''}`} width={size.width} layout={layout} cols={COLS} rowHeight={size.rowHeight} maxRows={ROWS}
          margin={[merged ? 0 : gap, merged ? 0 : gap]} isBounded={false} compactType={null} preventCollision={false} allowOverlap useCSSTransforms={false}
          isDraggable={!merged} isResizable={false} onDragStop={onDrop}
          draggableHandle=".charts-widget-drag-handle" draggableCancel="button, input, textarea, a, select, [role=tab], .charts-no-drag">
          {drawn.map(w => {
            const free = seams && freeEdges(seams, w)
            return (
              <div key={w.id} data-widget-id={w.id} data-widget-type={w.type} data-chart-color={inFront(w).type === 'chart' ? inFront(w).color : undefined} data-maximized={w.id === maxId ? '' : undefined}>
                {!merged && !maxId && <button type="button" className={css.mover} aria-label={`Move or resize ${typeName(w.type)}`} onKeyDown={e => onMoverKey(e, w)}>Arrow keys move it, Shift and an arrow key resize it</button>}
                <BoardWidget widget={w} acts={acts} merged={merged} inGrid onMax={onMax} maximized={w.id === maxId} />
                {!maxId && CUSTOM_RESIZE_HANDLES.filter(({ dir }) => !free || dir.split('').every(edge => free[edge])).map(({ dir, style, cursor, corner }) => (
                  <div key={dir} onPointerDown={e => startResize(e, w, dir)} data-guide={`widget.resize.${dir}`} style={{ ...style, cursor }}
                    className={corner ? `${styles.rzHandle} ${styles.rzCorner} ${styles[`rz_${dir}`]}${merged ? ` ${styles.rzNoMark}` : ''}` : styles.rzHandle} />
                ))}
                {resizingId === w.id && <div className={styles.rzPlaceholder} />}
              </div>
            )
          })}
        </GridLayout>
      )}
      {merged && !maxId && size && size.width > 0 && (
        <MergedSeamOverlay widgets={widgets} cols={COLS} rows={ROWS} colWidth={size.width / COLS} rowHeight={size.rowHeight} minWFor={minWFor} minHFor={minHFor}
          onResize={(next, done) => { if (done) { api.acceptBoxes(next); setSeam(null) } else setSeam(next) }} />
      )}
      {pending && size && <AddGhost widgets={stored} pending={pending} setPending={setPending} onPlace={onPlace} body={body} gap={merged ? 0 : gap} rowHeight={size.rowHeight} />}
      {stored.length > 0 && drawn.length === 0 && (
        <div className={styles.emptyBoard} data-testid="all-away">
          <div className={styles.emptyBoardTitle}>{stored.length > 1 ? 'Every widget here is in a window of its own' : 'The widget here is in a window of its own'}</div>
          <div className={styles.emptyBoardHint}>Close its window to put a widget back in its place.</div>
        </div>
      )}
      {stored.length === 0 && (
        <div className={styles.emptyBoard} data-testid="empty-board">
          <div className={styles.emptyBoardTitle}>This board is empty</div>
          <button type="button" className={styles.emptyBoardBtn} onClick={onAdd}><UIcon name="plus" size={14} gold />Add widget</button>
          {onDescribe && <button type="button" className={styles.emptyBoardBtn} onClick={onDescribe}><UIcon name="sparkle" size={14} gold />Describe the board</button>}
          <div className={styles.emptyBoardHint}>{onDescribe ? 'Add widgets one by one, or say in your own words what the board is for.' : 'Start with Results and a chart.'}</div>
        </div>
      )}
    </>
  )
}
