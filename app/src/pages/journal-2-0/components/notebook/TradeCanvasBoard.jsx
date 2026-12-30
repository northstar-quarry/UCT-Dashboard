import {
  memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
} from 'react'
import UIcon from '../../../../components/ui/UIcon'
import MenuButton from '../../board/MenuButton'
import useNoteBacklinksList from '../../hooks/useNoteBacklinksList'
import { TOOLBAR_ICON } from '../../lib/notebookIcons'
import { useNoteNavigation } from '../../lib/splitView'
import { CARD_MENU } from './CardMenu'
import NoteGlyph from './noteGlyphs'
import CanvasItem, { NO_LEVELS } from './TradeCanvasItem'
import { watchSize } from '../../lib/watchers'
import { ArrowDialog, ChartDialog, KeysDialog, LevelDialog, LinkThesisDialog } from './TradeCanvasDialogs'
import {
  BIG_STEP, CHART_MIN_ZOOM, GRID, SIZES, ZOOM_STEP,
  addEdge, addItems, addLevels, boardFromEditor, centerOn, clampZoom, commitBoard, duplicateItems,
  edgeLine, fitCamera, fmtPrice, itemLabel, itemOnScreen, loadHistoryHelpers, makeChart, makeSticky,
  makeTextCard, moveItems, placeFor, readingOrder, removeEdge, removeItems, removeLevel, resizeItem,
  roleOf, snap, sortedLevels, tfLabel, updateItem, updateLevel, visibleIds, zoomAt,
} from '../../lib/tradeCanvas'
import styles from './TradeCanvasBoard.module.css'

/**
 * Wave 11 lane 11D — THE TRADE-PLAN CANVAS. An infinite, pannable, zoomable
 * board of text cards, sticky notes, live or frozen charts, price levels and
 * arrows, rendered in place of the text editor for a note whose body is one
 * `tradeCanvas` node.
 *
 * ⛔⛔ THE EDITOR IS THE STORE. The board reads its state from the editor's
 * canvas node on every transaction and writes back through `commitBoard` (one
 * transaction per change), so the note's own autosave, compare-and-set, offline
 * outbox, schema guard, version history and undo all apply unchanged. Undo IS
 * the editor's undo.
 *
 * ⛔ PERFORMANCE: only the cards on screen are rendered; a pan or zoom moves one
 * layer (a transform written straight to the DOM, no React render); a drag
 * writes the dragged cards' transforms straight to the DOM and commits ONCE on
 * release; every card is memoised and receives one stable `api` object, so no
 * pointer move re-renders a card. The arrows re-render during a drag through
 * their own tiny store.
 *
 * ⛔ EVERY ACTION HAS A REAL CONTROL. Drag, pinch and double-click are
 * conveniences; the toolbar with its menu, the bar of the selected card, the
 * levels list and the windows reach everything by keyboard and by touch (HTML5
 * drag never fires on touch).
 *
 * Props:
 *   editor          the note's TipTap editor (holds the canvas node)
 *   noteId, noteTitle, ticker
 *   readOnly        locked, unreadable, or the canvas gate is off
 *   readOnlyReason  a sentence shown above a read-only board (or null)
 *   onLinkFromNote(note)  open `note` offering to link this canvas at its end
 */

export const CANVAS_MENU = 'Options for this canvas'
const DRAG_SLOP = 4
const NARROW = 560

function createDragStore() {
  let state = null
  const subs = new Set()
  return {
    get: () => state,
    set: (s) => { state = s; subs.forEach((f) => f()) },
    subscribe: (f) => { subs.add(f); return () => subs.delete(f) },
  }
}

const EdgeLayer = memo(function EdgeLayer({ items, edges, dragStore, markerId }) {
  const drag = useSyncExternalStore(dragStore.subscribe, dragStore.get, dragStore.get)
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const boxOf = (id) => {
    const it = byId.get(id)
    if (!it || !drag) return it || null
    let b = it
    if (drag.ids && drag.ids.has(id)) b = { ...b, x: b.x + drag.dx, y: b.y + drag.dy }
    if (drag.resize && drag.resize.id === id) b = { ...b, w: drag.resize.w, h: drag.resize.h }
    return b
  }
  if (!edges.length) return null
  return (
    <svg className={styles.edges} width="1" height="1" aria-hidden="true" focusable="false">
      <defs>
        <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
          <path d="M0,0 L10,5 L0,10 z" className={styles.edgeHead} />
        </marker>
      </defs>
      {edges.map((e) => {
        const a = boxOf(e.from)
        const b = boxOf(e.to)
        if (!a || !b) return null
        const l = edgeLine(a, b)
        return (
          <g key={e.id} data-canvas-edge={e.id}>
            <line x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} className={styles.edgeLine} markerEnd={`url(#${markerId})`} vectorEffect="non-scaling-stroke" />
            {e.label && <text x={(l.x1 + l.x2) / 2} y={(l.y1 + l.y2) / 2 - 6} className={styles.edgeLabel} textAnchor="middle">{e.label}</text>}
          </g>
        )
      })}
    </svg>
  )
})

const isTyping = (el) => {
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

export default function TradeCanvasBoard({
  editor, noteId, noteTitle = '', ticker = null, readOnly = false, readOnlyReason = null, onLinkFromNote = null,
}) {
  const markerId = `${useId().replace(/:/g, '')}-arrow`
  const [board, setBoard] = useState(() => boardFromEditor(editor))
  const boardRef = useRef(board)
  boardRef.current = board
  const [selection, setSelection] = useState(() => new Set())
  const selRef = useRef(selection)
  selRef.current = selection
  const [currentId, setCurrentId] = useState(null)
  const [editingId, setEditingId] = useState(null)
  const editingRef = useRef(null)
  editingRef.current = editingId
  const [dialog, setDialog] = useState(null) // {kind, ...}
  const [announce, setAnnounce] = useState('')
  const [levelsChosen, setLevelsOpen] = useState(null) // null: open where there is room for it beside the cards
  const [snapOn, setSnapOn] = useState(true)
  const [visible, setVisible] = useState(() => new Set())
  const [zoomOk, setZoomOk] = useState(true)
  const [narrow, setNarrow] = useState(false) // the board itself: a phone, or a note beside the list on a tablet
  const dragStore = useMemo(createDragStore, [])
  // "What links to this plan": shown ON the board, open (walk run 2: the note's own
  // "Linked from" section starts collapsed, below a tall board -- the plan's thesis
  // was there and out of sight).
  const backlinks = useNoteBacklinksList(noteId)
  const goToNote = useNoteNavigation()

  const viewportRef = useRef(null)
  const layerRef = useRef(null)
  const zoomLabelRef = useRef(null)
  const camRef = useRef({ x: 0, y: 0, z: 1 })
  const sizeRef = useRef({ w: 0, h: 0 })
  const elsRef = useRef(new Map())
  const pendingFocusRef = useRef(null)
  const rafRef = useRef(0)
  const gestureRef = useRef(null)
  const pointersRef = useRef(new Map())
  // The editor's own editable state (a lock, or the editor still adopting the
  // note) can change without a React render here, so it is read as a store.
  const editorEditable = useSyncExternalStore(
    useCallback((cb) => {
      if (!editor) return () => {}
      editor.on('transaction', cb)
      const t = setInterval(cb, 400)
      return () => { editor.off('transaction', cb); clearInterval(t) }
    }, [editor]),
    () => Boolean(editor && !editor.isDestroyed && editor.isEditable),
    () => false,
  )
  const editable = !readOnly && editorEditable

  useEffect(() => { loadHistoryHelpers() }, [])

  // ── the editor is the store ────────────────────────────────────────────────
  useEffect(() => {
    if (!editor) return undefined
    const sync = () => {
      const next = boardFromEditor(editor)
      if (next !== boardRef.current) setBoard(next)
    }
    sync()
    editor.on('transaction', sync)
    return () => { editor.off('transaction', sync) }
  }, [editor])

  // Drop selection entries whose card is gone (an undo, a delete, a reload).
  useEffect(() => {
    const ids = new Set(board.items.map((i) => i.id))
    setSelection((prev) => {
      let changed = false
      const next = new Set()
      prev.forEach((id) => { if (ids.has(id)) next.add(id); else changed = true })
      return changed ? next : prev
    })
    if (currentId && !ids.has(currentId)) setCurrentId(null)
    // a card that was opening for writing and is gone (an undo, a reload) releases the keys
    if (editingRef.current && !ids.has(editingRef.current)) { editingRef.current = null; setEditingId(null) }
  }, [board, currentId])

  const commit = useCallback((next, opts) => {
    if (readOnly) return false
    return commitBoard(editor, next, opts)
  }, [editor, readOnly])
  // The cards a keyboard action applies to: the selection when the focused card
  // is in it (or no card has focus), else the focused card alone.
  const targetIds = (onItem) => {
    const sel = selRef.current
    if (!onItem || sel.has(onItem)) return [...sel]
    const only = new Set([onItem])
    selRef.current = only
    setSelection(only)
    return [onItem]
  }

  // ── the camera ─────────────────────────────────────────────────────────────
  const recomputeVisible = useCallback(() => {
    rafRef.current = 0
    const cam = camRef.current
    const { w, h } = sizeRef.current
    const ids = visibleIds(boardRef.current.items, cam, w, h)
    setVisible((prev) => {
      if (prev.size === ids.length && ids.every((id) => prev.has(id))) return prev
      return new Set(ids)
    })
    setZoomOk(cam.z >= CHART_MIN_ZOOM)
  }, [])

  const applyCamera = useCallback((cam, { sync = false } = {}) => {
    camRef.current = cam
    const layer = layerRef.current
    if (layer) layer.style.transform = `translate3d(${cam.x}px, ${cam.y}px, 0) scale(${cam.z})`
    const vp = viewportRef.current
    if (vp) {
      const g = GRID * 4 * cam.z
      vp.style.backgroundSize = `${g}px ${g}px`
      vp.style.backgroundPosition = `${cam.x}px ${cam.y}px`
    }
    if (zoomLabelRef.current) zoomLabelRef.current.textContent = `${Math.round(cam.z * 100)}%`
    if (sync) { if (rafRef.current) cancelAnimationFrame(rafRef.current); recomputeVisible() }
    else if (!rafRef.current) rafRef.current = requestAnimationFrame(recomputeVisible)
  }, [recomputeVisible])

  // Size + the first fit (every card in view, never past 100%).
  const fittedRef = useRef(false)
  useLayoutEffect(() => {
    const vp = viewportRef.current
    if (!vp) return undefined
    const measure = () => {
      sizeRef.current = { w: vp.clientWidth, h: vp.clientHeight }
      setNarrow(vp.clientWidth > 0 && vp.clientWidth < NARROW)
      if (!fittedRef.current && sizeRef.current.w) {
        fittedRef.current = true
        applyCamera(fitCamera(boardRef.current.items, sizeRef.current.w, sizeRef.current.h), { sync: true })
      } else {
        applyCamera(camRef.current, { sync: true })
      }
    }
    measure()
    return watchSize(vp, measure)
  }, [applyCamera])

  // The zoom's figure is written by hand, above. A narrow board has none; the one drawn as it gets wide said "100%" at any zoom.
  useLayoutEffect(() => {
    if (zoomLabelRef.current) zoomLabelRef.current.textContent = `${Math.round(camRef.current.z * 100)}%`
  }, [narrow])

  // New items (an add, an undo) may land off the rendered set.
  useEffect(() => { recomputeVisible() }, [board.items, recomputeVisible])
  useEffect(() => () => { if (rafRef.current) cancelAnimationFrame(rafRef.current) }, [])

  const zoomBy = useCallback((factor, px, py) => {
    const { w, h } = sizeRef.current
    applyCamera(zoomAt(camRef.current, factor, px ?? w / 2, py ?? h / 2), { sync: true })
  }, [applyCamera])
  const fitAll = useCallback(() => {
    const { w, h } = sizeRef.current
    applyCamera(fitCamera(boardRef.current.items, w, h), { sync: true })
  }, [applyCamera])

  // ── focus: a card the keyboard moves to may be off screen (not rendered) ──
  const focusItem = useCallback((id) => {
    const item = boardRef.current.items.find((i) => i.id === id)
    if (!item) return
    const { w, h } = sizeRef.current
    if (!itemOnScreen(item, camRef.current, w, h)) applyCamera(centerOn(item, camRef.current, w, h), { sync: true })
    setCurrentId(id)
    pendingFocusRef.current = id
    const el = elsRef.current.get(id)
    if (el) { el.focus({ preventScroll: true }); pendingFocusRef.current = null }
  }, [applyCamera])
  useEffect(() => {
    const id = pendingFocusRef.current
    if (!id) return
    const el = elsRef.current.get(id)
    if (el) { el.focus({ preventScroll: true }); pendingFocusRef.current = null }
  })
  const focusBoard = useCallback(() => { viewportRef.current?.focus({ preventScroll: true }) }, [])

  const order = useMemo(() => readingOrder(board.items), [board.items])
  const say = useCallback((s) => { setAnnounce(''); requestAnimationFrame(() => setAnnounce(s)) }, [])

  // ── the stable api every card receives ─────────────────────────────────────
  const actions = useRef({})
  const api = useMemo(() => ({
    register: (id, el) => { if (el) elsRef.current.set(id, el); else elsRef.current.delete(id) },
    focused: (id) => actions.current.focused(id),
    finishEdit: (id, text, opts) => actions.current.finishEdit(id, text, opts),
  }), [])
  actions.current.focused = (id) => { setCurrentId(id) }
  actions.current.finishEdit = (id, text, { refocus } = {}) => {
    if (editingRef.current !== id) return
    editingRef.current = null
    setEditingId(null)
    const item = boardRef.current.items.find((i) => i.id === id)
    if (item && item.text !== text) commit(updateItem(boardRef.current, id, { text }))
    if (refocus) focusItem(id)
  }

  // ── adding things ──────────────────────────────────────────────────────────
  const addItem = useCallback((item, what) => {
    const { board: next, added, refused } = addItems(boardRef.current, [item])
    if (refused || !added.length) { say('This canvas is full (300 items). Delete something to add more.'); return null }
    if (!commit(next)) return null
    setSelection(new Set(added))
    // A free spot may be off screen: bring the new card into view.
    const { w, h } = sizeRef.current
    if (!itemOnScreen(item, camRef.current, w, h)) applyCamera(centerOn(item, camRef.current, w, h), { sync: true })
    say(`${what} added.`)
    return added[0]
  }, [applyCamera, commit, say])

  const addText = useCallback((kind = 'text', at = null) => {
    if (!editable) return
    const size = SIZES[kind]
    const { w, h } = sizeRef.current
    const pos = at || placeFor(boardRef.current, camRef.current, w, h, size)
    const item = kind === 'sticky' ? makeSticky(pos) : makeTextCard(pos)
    const id = addItem(item, kind === 'sticky' ? 'Sticky note' : 'Text card')
    // editingRef is set NOW, not on the next render: a key pressed before the card's text
    // box mounts must not reach the board's single-letter shortcuts (walk run 2: typing
    // straight after T opened the chart and arrow dialogs from the letters of the words).
    if (id) { editingRef.current = id; setCurrentId(id); setEditingId(id) }
  }, [addItem, editable])

  const openChartDialog = useCallback((item = null) => {
    if (!editable) return
    setDialog({ kind: 'chart', item })
  }, [editable])
  const submitChart = (vals) => {
    const item = dialog?.item
    setDialog(null)
    if (item) {
      if (commit(updateItem(boardRef.current, item.id, vals))) say(`${vals.symbol} chart saved.`)
      focusItem(item.id)
      return
    }
    const { w, h } = sizeRef.current
    const pos = placeFor(boardRef.current, camRef.current, w, h, SIZES.chart)
    const id = addItem(makeChart({ ...pos, ...vals }), `${vals.symbol} ${vals.mode === 'frozen' ? 'frozen' : 'live'} chart`)
    if (id) focusItem(id)
  }

  const charts = useMemo(() => board.items.filter((i) => i.kind === 'chart'), [board.items])
  const levelsByChart = useMemo(() => {
    const m = new Map()
    for (const lv of board.levels) {
      if (!lv.chartId) continue
      if (!m.has(lv.chartId)) m.set(lv.chartId, [])
      m.get(lv.chartId).push(lv)
    }
    return m
  }, [board.levels])

  const openLevelDialog = useCallback((level = null) => {
    if (!editable) return
    const sel = [...selRef.current]
    const selChart = sel.length === 1 ? boardRef.current.items.find((i) => i.id === sel[0] && i.kind === 'chart') : null
    const onlyChart = charts.length === 1 ? charts[0] : null
    setDialog({ kind: 'level', level, defaultChartId: (selChart || onlyChart)?.id || null })
  }, [charts, editable])
  const submitLevels = (rows) => {
    const level = dialog?.level
    setDialog(null)
    if (level) {
      const r = rows[0]
      if (commit(updateLevel(boardRef.current, level.id, r))) say(`${r.label || 'Level'} saved at ${fmtPrice(r.price)}.`)
      return
    }
    if (commit(addLevels(boardRef.current, rows))) {
      say(`${rows.map((r) => `${r.label} ${fmtPrice(r.price)}`).join(', ')} added.`)
      setLevelsOpen(true)
    }
  }
  const deleteLevel = (lv) => {
    if (!editable) return
    if (commit(removeLevel(boardRef.current, lv.id))) say(`${lv.label} level deleted. Undo brings it back.`)
  }

  const openArrowDialog = useCallback((fromId) => {
    if (!editable) return
    const from = boardRef.current.items.find((i) => i.id === fromId)
    if (from) setDialog({ kind: 'arrow', fromId })
  }, [editable])

  // ── selection-wide actions ─────────────────────────────────────────────────
  const deleteSelection = useCallback(() => {
    if (!editable) return
    const ids = [...selRef.current]
    if (!ids.length) return
    const ord = readingOrder(boardRef.current.items).map((i) => i.id)
    const firstIdx = Math.min(...ids.map((id) => ord.indexOf(id)).filter((i) => i >= 0))
    const remaining = ord.filter((id) => !ids.includes(id))
    if (!commit(removeItems(boardRef.current, ids))) return
    setSelection(new Set())
    say(`${ids.length === 1 ? 'Card' : `${ids.length} cards`} deleted. Press Ctrl+Z (or Undo) to bring ${ids.length === 1 ? 'it' : 'them'} back.`)
    // ⛔ Focus is never lost: the card that took the deleted one's place, else the board.
    const nextId = remaining[Math.min(Number.isFinite(firstIdx) ? firstIdx : 0, remaining.length - 1)]
    if (nextId) focusItem(nextId); else { setCurrentId(null); focusBoard() }
  }, [commit, editable, focusBoard, focusItem, say])

  const duplicateSelection = useCallback(() => {
    if (!editable) return
    const ids = [...selRef.current]
    if (!ids.length) return
    const { board: next, ids: added } = duplicateItems(boardRef.current, ids)
    if (!added.length) { say('This canvas is full (300 items).'); return }
    if (!commit(next)) return
    setSelection(new Set(added))
    say(`${added.length === 1 ? 'Card' : `${added.length} cards`} duplicated.`)
    focusItem(added[0])
  }, [commit, editable, focusItem, say])

  const resizeSelection = useCallback((dw, dh) => {
    if (!editable) return
    let b = boardRef.current
    for (const id of selRef.current) {
      const it = b.items.find((i) => i.id === id)
      if (it) b = resizeItem(b, id, it.w + dw, it.h + dh)
    }
    if (commit(b, { merge: true })) {
      const one = selRef.current.size === 1 ? b.items.find((i) => selRef.current.has(i.id)) : null
      if (one) say(`${itemLabel(one)} is ${one.w} by ${one.h}.`)
    }
  }, [commit, editable, say])

  const nudgeSelection = useCallback((dx, dy) => {
    if (!editable) return
    const ids = [...selRef.current]
    if (!ids.length) return
    const next = moveItems(boardRef.current, ids, dx, dy)
    if (commit(next, { merge: true })) {
      const one = ids.length === 1 ? next.items.find((i) => i.id === ids[0]) : null
      if (one) {
        const { w, h } = sizeRef.current
        if (!itemOnScreen(one, camRef.current, w, h)) applyCamera(centerOn(one, camRef.current, w, h), { sync: true })
        say(`Moved to ${one.x}, ${one.y}.`)
      }
    }
  }, [applyCamera, commit, editable, say])

  const undo = useCallback(() => { if (editable) { editor.commands.undo(); say('Undone.') } }, [editable, editor, say])
  const redo = useCallback(() => { if (editable) { editor.commands.redo(); say('Redone.') } }, [editable, editor, say])

  const editItem = useCallback((id) => {
    const item = boardRef.current.items.find((i) => i.id === id)
    if (!item || !editable) return
    if (item.kind === 'chart') openChartDialog(item)
    else { editingRef.current = id; setCurrentId(id); setEditingId(id) }
  }, [editable, openChartDialog])

  // ── keyboard ───────────────────────────────────────────────────────────────
  const onKeyDown = (e) => {
    // React hands on what happens in a menu that hangs on the page's body: its keys are not the board's.
    if (isTyping(e.target) || !viewportRef.current?.contains(e.target)) return
    // A card is opening for writing and its text box has not taken focus yet: no
    // shortcut may fire from what the member is already typing.
    if (editingRef.current && e.key !== 'Escape' && e.key !== 'Tab') { if (e.key.length === 1) e.preventDefault(); return }
    const mod = e.ctrlKey || e.metaKey
    const itemEl = e.target.closest?.('[data-canvas-item]')
    const onItem = itemEl ? itemEl.getAttribute('data-canvas-item') : null
    const sel = selRef.current
    const step = e.shiftKey ? BIG_STEP : GRID
    if (e.key === 'Tab') {
      // Only the board itself and its cards walk the cards; a control in the
      // board's chrome tabs on as any control does.
      if (!order.length || (!onItem && e.target !== viewportRef.current)) return
      const ids = order.map((i) => i.id)
      const at = onItem ? ids.indexOf(onItem) : -1
      const nextIdx = e.shiftKey ? at - 1 : at + 1
      if (onItem === null && e.shiftKey) return            // leave the board backwards
      if (nextIdx < 0 || nextIdx >= ids.length) return     // leave the board: no keyboard trap
      e.preventDefault()
      // Single selection follows the focus; a selection of several is kept.
      if (sel.size <= 1) { selRef.current = new Set([ids[nextIdx]]); setSelection(selRef.current) }
      focusItem(ids[nextIdx])
      return
    }
    if (mod && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return }
    if (mod && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); redo(); return }
    if (mod && (e.key === 'd' || e.key === 'D')) { e.preventDefault(); targetIds(onItem); duplicateSelection(); return }
    if (mod && (e.key === 'a' || e.key === 'A')) {
      e.preventDefault()
      setSelection(new Set(boardRef.current.items.map((i) => i.id)))
      say(`${boardRef.current.items.length} cards selected.`)
      return
    }
    if (mod || e.altKey && !e.key.startsWith('Arrow')) return
    if (e.key.startsWith('Arrow')) {
      e.preventDefault()
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
      if ((onItem || sel.size) && e.altKey) { targetIds(onItem); resizeSelection(dx, dy); return }
      if (onItem || sel.size) { targetIds(onItem); nudgeSelection(dx, dy); return }
      // nothing selected: the keys move the view
      const c = camRef.current
      applyCamera({ ...c, x: c.x - dx * 4, y: c.y - dy * 4 })
      return
    }
    switch (e.key) {
      case 'Enter':
        if (onItem) { e.preventDefault(); editItem(onItem) }
        return
      case ' ':
        if (onItem) {
          e.preventDefault()
          setSelection((prev) => {
            const next = new Set(prev)
            if (next.has(onItem)) next.delete(onItem); else next.add(onItem)
            return next
          })
        }
        return
      case 'Delete':
      case 'Backspace':
        if (onItem || sel.size) { e.preventDefault(); targetIds(onItem); deleteSelection() }
        return
      case 'Escape':
        if (sel.size) { e.preventDefault(); setSelection(new Set()); say('Selection cleared.') }
        return
      case '+':
      case '=':
        e.preventDefault(); zoomBy(ZOOM_STEP); return
      case '-':
      case '_':
        e.preventDefault(); zoomBy(1 / ZOOM_STEP); return
      case '0':
        e.preventDefault(); fitAll(); return
      case '?':
        e.preventDefault(); setDialog({ kind: 'keys' }); return
      default:
        break
    }
    const k = e.key.toLowerCase()
    if (!editable) return
    if (k === 't') { e.preventDefault(); addText('text') }
    else if (k === 's') { e.preventDefault(); addText('sticky') }
    else if (k === 'c') { e.preventDefault(); openChartDialog() }
    else if (k === 'l') { e.preventDefault(); openLevelDialog() }
    else if (k === 'a') {
      const from = onItem || (sel.size === 1 ? [...sel][0] : null)
      if (from) { e.preventDefault(); openArrowDialog(from) }
      else say('Select a card first, then press A to draw an arrow from it.')
    }
  }

  // ── pointer: pan, pinch, drag, resize (one delegated handler) ──────────────
  const worldDelta = (dxScreen, dyScreen) => ({ dx: dxScreen / camRef.current.z, dy: dyScreen / camRef.current.z })

  const onPointerDown = (e) => {
    if (e.button !== undefined && e.button !== 0 && e.pointerType === 'mouse') return
    const t = e.target
    if (!viewportRef.current?.contains(t)) return
    // Controls inside the board (toolbar, panels, a card's editor) keep their own clicks --
    // but only a FIRST finger. ⛔ Walk run 5: on a phone the second finger of a pinch landed
    // on a panel over the board, was ignored here, and the pinch never became one.
    const ongoing = pointersRef.current.size > 0 && e.isPrimary !== true
    if (!ongoing && t.closest('button, input, textarea, select, a, [data-canvas-chrome]')) return
    const vp = viewportRef.current
    // ⛔ Walk run 3: a finger whose pointerup never reached the board (it lifted outside,
    // or the browser dropped it) stayed in this map, so the NEXT two-finger pinch counted
    // three pointers and never became a pinch. The first pointer of a new gesture is the
    // primary one: it starts the map afresh.
    if (e.isPrimary === true) pointersRef.current.clear()
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    try { vp.setPointerCapture(e.pointerId) } catch { /* not every environment supports capture */ }
    if (pointersRef.current.size === 2) {
      // a second finger: pinch, whatever the first one was doing
      cancelDragPreview()
      const [a, b] = [...pointersRef.current.values()]
      gestureRef.current = { kind: 'pinch', dist: Math.hypot(a.x - b.x, a.y - b.y), cam: camRef.current }
      return
    }
    const resizeId = t.closest('[data-canvas-resize]')?.getAttribute('data-canvas-resize')
    const itemId = t.closest('[data-canvas-item]')?.getAttribute('data-canvas-item')
    if (resizeId && editable) {
      const item = boardRef.current.items.find((i) => i.id === resizeId)
      if (item) gestureRef.current = { kind: 'resize', id: resizeId, sx: e.clientX, sy: e.clientY, w: item.w, h: item.h, moved: false }
      e.preventDefault()
      return
    }
    if (itemId) {
      if (editingRef.current === itemId) return
      const sel = selRef.current
      let ids
      if (e.shiftKey || e.metaKey || e.ctrlKey) {
        const next = new Set(sel)
        if (next.has(itemId)) next.delete(itemId); else next.add(itemId)
        setSelection(next)
        ids = next.has(itemId) ? [...next] : []
      } else if (sel.has(itemId)) {
        ids = [...sel]
      } else {
        setSelection(new Set([itemId]))
        ids = [itemId]
      }
      setCurrentId(itemId)
      elsRef.current.get(itemId)?.focus({ preventScroll: true })
      gestureRef.current = editable && ids.length
        ? { kind: 'drag', ids: new Set(ids), sx: e.clientX, sy: e.clientY, moved: false }
        : null
      return
    }
    gestureRef.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, cam: camRef.current, moved: false }
  }

  const dragFrame = useRef(0)
  const previewDrag = (g) => {
    const items = boardRef.current.items
    for (const it of items) {
      if (!g.ids.has(it.id)) continue
      const el = elsRef.current.get(it.id)
      if (el) el.style.transform = `translate3d(${it.x + g.dx}px, ${it.y + g.dy}px, 0)`
    }
    if (!dragFrame.current) {
      dragFrame.current = requestAnimationFrame(() => {
        dragFrame.current = 0
        const cur = gestureRef.current
        if (cur && cur.kind === 'drag') dragStore.set({ ids: cur.ids, dx: cur.dx, dy: cur.dy })
      })
    }
  }
  function cancelDragPreview() {
    const g = gestureRef.current
    if (g && g.kind === 'drag' && g.moved) {
      for (const it of boardRef.current.items) {
        if (!g.ids.has(it.id)) continue
        const el = elsRef.current.get(it.id)
        if (el) el.style.transform = `translate3d(${it.x}px, ${it.y}px, 0)`
      }
    }
    if (g && g.kind === 'resize' && g.moved) {
      const it = boardRef.current.items.find((i) => i.id === g.id)
      const el = elsRef.current.get(g.id)
      if (it && el) { el.style.width = `${it.w}px`; el.style.height = `${it.h}px` }
    }
    dragStore.set(null)
    gestureRef.current = null
  }

  const onPointerMove = (e) => {
    if (!pointersRef.current.has(e.pointerId)) return
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    const g = gestureRef.current
    if (!g) return
    if (g.kind === 'pinch') {
      const [a, b] = [...pointersRef.current.values()]
      if (!a || !b) return
      const dist = Math.hypot(a.x - b.x, a.y - b.y)
      const rect = viewportRef.current.getBoundingClientRect()
      const mx = (a.x + b.x) / 2 - rect.left
      const my = (a.y + b.y) / 2 - rect.top
      const factor = dist / Math.max(1, g.dist)
      applyCamera(zoomAt(g.cam, factor, mx, my))
      return
    }
    const dxs = e.clientX - g.sx
    const dys = e.clientY - g.sy
    if (!g.moved && Math.hypot(dxs, dys) < DRAG_SLOP) return
    g.moved = true
    if (g.kind === 'pan') {
      applyCamera({ ...g.cam, x: g.cam.x + dxs, y: g.cam.y + dys })
    } else if (g.kind === 'drag') {
      const { dx, dy } = worldDelta(dxs, dys)
      g.dx = snapOn ? snap(dx) : Math.round(dx)
      g.dy = snapOn ? snap(dy) : Math.round(dy)
      previewDrag(g)
    } else if (g.kind === 'resize') {
      const { dx, dy } = worldDelta(dxs, dys)
      g.nw = Math.max(40, Math.round(snapOn ? snap(g.w + dx) : g.w + dx))
      g.nh = Math.max(40, Math.round(snapOn ? snap(g.h + dy) : g.h + dy))
      const el = elsRef.current.get(g.id)
      if (el) { el.style.width = `${g.nw}px`; el.style.height = `${g.nh}px` }
      dragStore.set({ resize: { id: g.id, w: g.nw, h: g.nh } })
    }
  }

  const endPointer = (e) => {
    pointersRef.current.delete(e.pointerId)
    try { viewportRef.current?.releasePointerCapture(e.pointerId) } catch { /* already released */ }
    const g = gestureRef.current
    if (!g) return
    if (g.kind === 'pinch') {
      if (pointersRef.current.size < 2) gestureRef.current = null
      return
    }
    gestureRef.current = null
    dragStore.set(null)
    if (e.type === 'pointercancel') { gestureRef.current = g; cancelDragPreview(); return }
    if (g.kind === 'pan' && !g.moved) {
      // a click on empty space clears the selection
      if (selRef.current.size) setSelection(new Set())
      return
    }
    if (g.kind === 'drag' && g.moved && (g.dx || g.dy)) {
      const next = moveItems(boardRef.current, [...g.ids], g.dx, g.dy)
      if (!commit(next)) { gestureRef.current = g; cancelDragPreview() }
      else say(`${g.ids.size === 1 ? 'Card' : `${g.ids.size} cards`} moved.`)
      return
    }
    if (g.kind === 'resize' && g.moved) {
      const next = resizeItem(boardRef.current, g.id, g.nw, g.nh)
      if (!commit(next)) { gestureRef.current = g; cancelDragPreview() }
    }
  }

  const onDoubleClick = (e) => {
    if (!editable) return
    if (e.target.closest('button, input, textarea, select, [data-canvas-chrome]')) return
    const itemId = e.target.closest('[data-canvas-item]')?.getAttribute('data-canvas-item')
    if (itemId) { editItem(itemId); return }
    const rect = viewportRef.current.getBoundingClientRect()
    const cam = camRef.current
    const x = snap((e.clientX - rect.left - cam.x) / cam.z - SIZES.text.w / 2)
    const y = snap((e.clientY - rect.top - cam.y) / cam.z - SIZES.text.h / 2)
    addText('text', { x, y })
  }

  // Wheel: Ctrl/⌘ (and a trackpad pinch) zooms at the pointer, otherwise pans.
  useEffect(() => {
    const vp = viewportRef.current
    if (!vp) return undefined
    const onWheel = (e) => {
      if (e.target.closest?.('[data-canvas-chrome], textarea')) return
      e.preventDefault()
      const rect = vp.getBoundingClientRect()
      if (e.ctrlKey || e.metaKey) {
        applyCamera(zoomAt(camRef.current, Math.exp(-e.deltaY * 0.0025), e.clientX - rect.left, e.clientY - rect.top))
      } else {
        const c = camRef.current
        applyCamera({ ...c, x: c.x - e.deltaX, y: c.y - e.deltaY })
      }
    }
    vp.addEventListener('wheel', onWheel, { passive: false })
    return () => vp.removeEventListener('wheel', onWheel)
  }, [applyCamera])

  // ── render ─────────────────────────────────────────────────────────────────
  const rendered = useMemo(() => board.items.filter((i) => visible.has(i.id)), [board.items, visible])
  const selList = useMemo(() => board.items.filter((i) => selection.has(i.id)), [board.items, selection])
  const one = selList.length === 1 ? selList[0] : null
  const empty = board.items.length === 0 && board.levels.length === 0
  const levels = useMemo(() => sortedLevels(board.levels), [board.levels])
  const levelsOpen = levels.length > 0 && (levelsChosen ?? !narrow)
  const levelsRef = useRef(null)
  // A list that was just asked for is brought into view: on a phone the foot of the board is below the fold.
  useEffect(() => { if (levelsChosen) levelsRef.current?.scrollIntoView?.({ block: 'nearest' }) }, [levelsChosen])
  const chartName = (id) => {
    const c = charts.find((x) => x.id === id)
    return c ? `${c.symbol} · ${tfLabel(c.tf)}` : null
  }
  const closeDialog = () => setDialog(null)
  const can = editable ? editor.can() : null
  const boardRows = [
    ...(levels.length ? [{ label: 'Show the levels', tick: levelsOpen, run: () => setLevelsOpen(!levelsOpen) }] : []),
    ...(editable ? [{ label: 'Snap to the grid', tick: snapOn, run: () => setSnapOn((v) => !v) }] : []),
    // a narrow board has no room for these beside the tools
    ...(narrow ? [
      { label: 'Zoom in', icon: 'plus', line: true, run: () => zoomBy(ZOOM_STEP) },
      { label: 'Zoom out', icon: 'collapse', run: () => zoomBy(1 / ZOOM_STEP) },
      { label: 'Show everything', icon: 'expand', run: fitAll },
    ] : []),
    ...(editable && onLinkFromNote ? [{ label: 'Link it from a thesis…', icon: 'link', line: true, run: () => setDialog({ kind: 'link' }) }] : []),
    ...(narrow ? [] : [{ label: 'Keys', icon: 'help', line: !(editable && onLinkFromNote), run: () => setDialog({ kind: 'keys' }) }]),
  ]
  const cardRows = [
    { label: 'Duplicate', icon: 'copy', run: duplicateSelection },
    { label: 'Make larger', icon: 'expand', run: () => resizeSelection(BIG_STEP, BIG_STEP / 2) },
    { label: 'Make smaller', icon: 'collapse', run: () => resizeSelection(-BIG_STEP, -BIG_STEP / 2) },
    { label: 'Delete', icon: 'trash', danger: true, line: true, run: deleteSelection },
  ]
  const steps = [
    ['Add a chart', 'Live, or as it was on one day', () => openChartDialog()],
    ['Add entry, stop and target', 'They are drawn as lines on the chart', () => openLevelDialog()],
    ['Link it from your thesis', `Or type [[ in the thesis and pick “${noteTitle || 'this plan'}”`, onLinkFromNote ? () => setDialog({ kind: 'link' }) : null],
  ]

  return (
    <section className={styles.board} aria-label="Trade-plan canvas" data-trade-canvas={noteId} data-narrow={narrow ? '' : undefined}>
      {readOnlyReason && <p className={styles.readOnly} role="status">{readOnlyReason}</p>}
      {backlinks.count > 0 && (
        <nav className={styles.linkedFrom} aria-label="Linked from" data-export-exclude="">
          <span>Linked from</span>
          {backlinks.notes.slice(0, 6).map((n) => (
            <button key={n.id} type="button" className={styles.linkedNote} onClick={(e) => goToNote(n.id, e)}>{n.title || 'Untitled'}</button>
          ))}
          {backlinks.count > 6 && <span>and {backlinks.count - 6} more</span>}
        </nav>
      )}
      <div className={styles.toolbar} role="toolbar" aria-label="Canvas tools" data-canvas-chrome data-export-exclude="">
        {editable && (
          <>
            <button type="button" className={styles.tool} onClick={() => addText('text')} aria-keyshortcuts="T" title="Add a text card (T)">
              <UIcon name="edit" {...TOOLBAR_ICON} /> Text
            </button>
            <button type="button" className={styles.tool} onClick={() => addText('sticky')} aria-keyshortcuts="S" title="Add a sticky note (S)">
              <UIcon name="pin" {...TOOLBAR_ICON} /> Sticky<span className={styles.wide}>&nbsp;note</span>
            </button>
            <button type="button" className={styles.tool} onClick={() => openChartDialog()} aria-keyshortcuts="C" title="Add a chart (C)">
              <UIcon name="chart" {...TOOLBAR_ICON} /> Chart
            </button>
            <button type="button" className={styles.tool} onClick={() => openLevelDialog()} aria-keyshortcuts="L" title="Add entry, stop and target (L)">
              <UIcon name="flag" {...TOOLBAR_ICON} /> Levels
            </button>
          </>
        )}
        <span className={styles.gap} />
        {editable && (
          <>
            <button type="button" className={styles.icon} onClick={undo} disabled={!can.undo()} aria-label="Undo" aria-keyshortcuts="Control+Z Meta+Z" title="Undo (Ctrl+Z)"><NoteGlyph name="undo" /></button>
            <button type="button" className={styles.icon} onClick={redo} disabled={!can.redo()} aria-label="Redo" aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z" title="Redo (Ctrl+Shift+Z)"><NoteGlyph name="redo" /></button>
          </>
        )}
        {!narrow && <button type="button" className={styles.icon} onClick={() => zoomBy(1 / ZOOM_STEP)} aria-label="Zoom out" aria-keyshortcuts="-" title="Zoom out (−)"><NoteGlyph name="less" /></button>}
        {!narrow && (
          <button type="button" className={styles.zoom} onClick={fitAll} aria-label="Show everything" aria-keyshortcuts="0" title="Show everything (0)">
            <span ref={zoomLabelRef}>100%</span>
          </button>
        )}
        {!narrow && <button type="button" className={styles.icon} onClick={() => zoomBy(ZOOM_STEP)} aria-label="Zoom in" aria-keyshortcuts="+" title="Zoom in (+)"><UIcon name="plus" {...TOOLBAR_ICON} /></button>}
        <MenuButton label={CANVAS_MENU} items={boardRows} className={styles.icon} size={16} testId="canvas-menu" />
      </div>

      <div
        ref={viewportRef}
        className={styles.viewport}
        tabIndex={0}
        role="application"
        aria-roledescription="canvas"
        aria-label={`Trade-plan canvas, ${board.items.length} card${board.items.length === 1 ? '' : 's'}. Tab moves between cards; press ? for every key.`}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onDoubleClick={onDoubleClick}
        data-zoom-ok={zoomOk ? 'true' : 'false'}
        data-levels={levelsOpen ? '' : undefined}
      >
        <div ref={layerRef} className={styles.layer}>
          <EdgeLayer items={board.items} edges={board.edges} dragStore={dragStore} markerId={markerId} />
          {rendered.map((item) => (
            <CanvasItem
              key={item.id}
              item={item}
              selected={selection.has(item.id)}
              current={currentId === item.id || (!currentId && order[0]?.id === item.id)}
              editing={editingId === item.id}
              readOnly={!editable}
              levels={item.kind === 'chart' ? (levelsByChart.get(item.id) || NO_LEVELS) : NO_LEVELS}
              zoomOk={item.kind === 'chart' ? zoomOk : true}
              api={api}
            />
          ))}
        </div>

        {empty && (
          <div className={styles.hint} data-canvas-chrome data-export-exclude="">
            {editable ? (
              <>
                <h3 className={styles.hintTitle}>Make your plan in three steps</h3>
                <ol className={styles.steps}>
                  {steps.map(([name, about, run], i) => {
                    const words = (
                      <>
                        <span className={styles.stepNumber} aria-hidden="true">{i + 1}</span>
                        <span id={`${markerId}-step${i}`} className={styles.stepName}>{name}</span>
                        <span id={`${markerId}-about${i}`} className={styles.stepAbout}>{about}</span>
                      </>
                    )
                    return (
                      <li key={name}>
                        {run
                          ? <button type="button" className={styles.step} aria-labelledby={`${markerId}-step${i}`} aria-describedby={`${markerId}-about${i}`} onClick={run}>{words}</button>
                          : <div className={styles.step}>{words}</div>}
                      </li>
                    )
                  })}
                </ol>
                <p className={styles.hintFoot}>
                  <span className={styles.byMouse}>Drag empty space to move around, Ctrl and the wheel zoom.</span>
                  <span className={styles.byFinger}>Drag to move around, pinch to zoom.</span>
                </p>
              </>
            ) : <p className={styles.hintFoot}>This canvas is empty.</p>}
          </div>
        )}

        {selList.length > 0 && editable && (
          <div className={styles.selBar} role="toolbar" aria-label="Selected cards" data-canvas-chrome data-export-exclude="">
            <span className={styles.selName}>{one ? itemLabel(one) : `${selList.length} cards`}</span>
            {one && <button type="button" className={styles.tool} onClick={() => editItem(one.id)}>Edit</button>}
            {one && <button type="button" className={styles.tool} onClick={() => openArrowDialog(one.id)} aria-keyshortcuts="A" title="Draw an arrow from this card (A)">Arrow</button>}
            <MenuButton label={one ? CARD_MENU : 'Options for these cards'} items={cardRows} className={styles.icon} size={16} testId="canvas-card-menu" />
          </div>
        )}

        {levelsOpen && (
          <section ref={levelsRef} className={styles.levels} aria-label="Plan levels" data-canvas-chrome>
            <div className={styles.levelsHead}>
              <h3 className={styles.levelsTitle}>Levels</h3>
              {editable && <button type="button" className={styles.icon} onClick={() => openLevelDialog()} aria-label="Add levels" title="Add levels" data-export-exclude=""><UIcon name="plus" size={16} gold={false} /></button>}
              <button type="button" className={styles.icon} onClick={() => { setLevelsOpen(false); focusBoard() }} aria-label="Hide the levels" title="Hide the levels" data-export-exclude=""><UIcon name="x" size={16} gold={false} /></button>
            </div>
            <ul className={styles.levelList}>
              {levels.map((lv) => {
                const words = (
                  <>
                    <span className={styles.levelDot} aria-hidden="true" />
                    <span className={styles.levelName}>{lv.label}{charts.length > 1 && chartName(lv.chartId) && <small>{chartName(lv.chartId)}</small>}</span>
                    <span className={styles.levelPrice}>{fmtPrice(lv.price)}</span>
                  </>
                )
                return (
                  <li key={lv.id} className={styles.levelRow} style={{ '--level-color': roleOf(lv.role).color }}>
                    {editable
                      ? <button type="button" className={styles.levelOpen} onClick={() => openLevelDialog(lv)} aria-label={`Edit ${lv.label} ${fmtPrice(lv.price)}`} title="Edit this level">{words}</button>
                      : <div className={styles.levelOpen}>{words}</div>}
                    {editable && (
                      <button type="button" className={styles.icon} onClick={() => deleteLevel(lv)} aria-label={`Delete ${lv.label} ${fmtPrice(lv.price)}`} title="Delete this level" data-export-exclude=""><UIcon name="x" size={16} gold={false} /></button>
                    )}
                  </li>
                )
              })}
            </ul>
          </section>
        )}
      </div>

      <div className={styles.srOnly} role="status" aria-live="polite">{announce}</div>

      {dialog?.kind === 'chart' && (
        <ChartDialog initial={dialog.item} defaultSymbol={ticker || charts[0]?.symbol || ''} onSubmit={submitChart} onClose={closeDialog} />
      )}
      {dialog?.kind === 'level' && (
        <LevelDialog initial={dialog.level} charts={charts} defaultChartId={dialog.defaultChartId} onSubmit={submitLevels} onClose={closeDialog} />
      )}
      {dialog?.kind === 'arrow' && (
        <ArrowDialog
          from={board.items.find((i) => i.id === dialog.fromId)}
          items={board.items}
          edges={board.edges}
          onAdd={(to, label) => {
            const from = dialog.fromId
            const next = addEdge(boardRef.current, from, to, label)
            setDialog(null)
            if (next === boardRef.current) say('That arrow is already there.')
            else if (commit(next)) say('Arrow added.')
          }}
          onRemove={(edgeId) => { if (commit(removeEdge(boardRef.current, edgeId))) say('Arrow removed. Undo brings it back.') }}
          onClose={closeDialog}
        />
      )}
      {dialog?.kind === 'link' && onLinkFromNote && (
        <LinkThesisDialog canvasId={noteId} onPick={(n) => { setDialog(null); onLinkFromNote(n) }} onClose={closeDialog} />
      )}
      {dialog?.kind === 'keys' && <KeysDialog onClose={closeDialog} />}
    </section>
  )
}
