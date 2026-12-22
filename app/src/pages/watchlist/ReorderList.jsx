// Watchlist "Edit order" mode (top-tier audit #2). The list's rows in the list's OWN order, each with a drag handle:
// a finger or a mouse drags a row by its handle (pointer events, so it works on iPhone, Android, iPad and desktop alike;
// HTML5 drag-and-drop never fires on touch), the arrow keys move a focused handle's row one place. Every move is shown
// at once and written with PUT /api/watchlists/{id}/reorder (`onCommit`); a write that fails puts the rows back where
// the server last had them and says so. The app's haptic engine ticks on pick-up, on each slot crossed and on drop.
//
// ⛔ Only the HANDLE takes the drag (touch-action: none there). The rest of each row keeps the page's own vertical
// scroll, so a long list still scrolls in this mode; near the scroller's top or bottom edge a drag scrolls it.
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { haptic } from '../../lib/nativeBridge'
import { moveId, dropIndex, shiftFor, sameOrder } from './reorderRules'
import styles from './ReorderList.module.css'

const EDGE_PX = 48          // a drag this close to the scroller's edge scrolls it
const EDGE_SPEED = 14       // px per frame at the very edge

function scrollParent(el) {
  let n = el?.parentElement
  while (n && n !== document.body) {
    const oy = getComputedStyle(n).overflowY
    if ((oy === 'auto' || oy === 'scroll') && n.scrollHeight > n.clientHeight) return n
    n = n.parentElement
  }
  return null
}

function fmtPrice(p) {
  if (!Number.isFinite(p)) return null
  return p >= 1 ? p.toFixed(2) : String(Number(p.toPrecision(4)))
}

export default function ReorderList({ items, quoteFor = null, onCommit, onRemove = null, onDone, sortNote = null, listName = 'list' }) {
  const ids = items.map((i) => i.id)
  const [order, setOrder] = useState(ids)
  const [drag, setDrag] = useState(null)        // { id, from, to, dy }
  const [status, setStatus] = useState('')      // the screen reader's line, and the visible error
  const [failed, setFailed] = useState(false)
  const confirmedRef = useRef(ids)              // the order the server last accepted
  const chainRef = useRef(Promise.resolve())    // writes land one after another, in the order made
  const listRef = useRef(null)
  const rowRefs = useRef(new Map())
  const dragRef = useRef(null)                  // the live drag (handlers read it, never a stale render)
  const rafRef = useRef(0)
  const byId = new Map(items.map((i) => [i.id, i]))

  // The list changed outside this mode (a row removed, another device's write): follow it while no drag is running
  // and no write of ours is pending. Ids we no longer hold drop out; new ones join at the end.
  const idsKey = ids.join('|')
  useEffect(() => {
    if (dragRef.current) return
    setOrder((cur) => {
      const have = new Set(ids)
      const kept = cur.filter((id) => have.has(id))
      const seen = new Set(kept)
      const next = [...kept, ...ids.filter((id) => !seen.has(id))]
      return sameOrder(next, cur) ? cur : next
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [idsKey])

  const commit = useCallback((next, movedId) => {
    setOrder(next)
    setFailed(false)
    const sym = byId.get(movedId)?.sym || ''
    const pos = next.indexOf(movedId) + 1
    setStatus(sym ? `${sym} moved to position ${pos} of ${next.length}` : '')
    chainRef.current = chainRef.current.then(() => Promise.resolve(onCommit(next)).then((ok) => {
      if (ok) { confirmedRef.current = next; return }
      throw new Error('refused')
    })).catch(() => {
      // Back to what the server holds, and say so: a move that silently undid itself reads as a broken drag.
      setOrder(confirmedRef.current)
      setFailed(true)
      setStatus('Could not save the new order. Check your connection and try again.')
      haptic('error')
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onCommit, idsKey])

  // ── pointer drag ──
  const measure = () => {
    const box = listRef.current?.getBoundingClientRect()
    if (!box) return null
    const mids = []
    for (const id of dragRef.current ? dragRef.current.order : order) {
      const r = rowRefs.current.get(id)?.getBoundingClientRect()
      mids.push(r ? r.top + r.height / 2 - box.top : 0)
    }
    return { mids, box }
  }

  const update = useCallback((clientY) => {
    const d = dragRef.current
    if (!d || !listRef.current) return
    const top = listRef.current.getBoundingClientRect().top
    const dy = (clientY - top) - d.startY
    const to = dropIndex(d.mids, d.from, d.mids[d.from] + dy)
    if (to !== d.to) haptic('selection')
    d.to = to
    d.dy = dy
    d.lastY = clientY
    setDrag({ id: d.id, from: d.from, to, dy })
  }, [])

  const autoScroll = useCallback(() => {
    rafRef.current = 0
    const d = dragRef.current
    if (!d || !d.scroller) return
    const r = d.scroller.getBoundingClientRect()
    let v = 0
    if (d.lastY < r.top + EDGE_PX) v = -EDGE_SPEED * Math.min(1, (r.top + EDGE_PX - d.lastY) / EDGE_PX)
    else if (d.lastY > r.bottom - EDGE_PX) v = EDGE_SPEED * Math.min(1, (d.lastY - (r.bottom - EDGE_PX)) / EDGE_PX)
    if (!v) return
    const before = d.scroller.scrollTop
    d.scroller.scrollTop = before + v
    if (d.scroller.scrollTop !== before) update(d.lastY)
    rafRef.current = requestAnimationFrame(autoScroll)
  }, [update])

  const end = useCallback((cancel) => {
    const d = dragRef.current
    if (!d) return
    dragRef.current = null
    if (rafRef.current) { cancelAnimationFrame(rafRef.current); rafRef.current = 0 }
    setDrag(null)
    if (cancel) return
    const next = moveId(d.order, d.from, d.to)
    haptic('light')
    if (!sameOrder(next, d.order)) commit(next, d.id)
  }, [commit])

  useEffect(() => () => { if (rafRef.current) cancelAnimationFrame(rafRef.current) }, [])

  const onHandleDown = (e, id) => {
    if (e.button != null && e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const from = order.indexOf(id)
    if (from < 0 || !listRef.current) return
    try { e.currentTarget.setPointerCapture?.(e.pointerId) } catch { /* jsdom, an old engine */ }
    dragRef.current = { id, from, to: from, order: order.slice(), mids: [], startY: 0, dy: 0, lastY: e.clientY, scroller: scrollParent(listRef.current) }
    const m = measure()
    const top = m ? m.box.top : 0
    dragRef.current.mids = m ? m.mids : order.map(() => 0)
    const row = rowRefs.current.get(id)?.getBoundingClientRect()
    dragRef.current.h = row ? row.height : 0
    dragRef.current.startY = e.clientY - top
    haptic('medium')
    setStatus('')
    setDrag({ id, from, to: from, dy: 0 })
  }
  const onHandleMove = (e) => {
    if (!dragRef.current) return
    e.preventDefault()
    update(e.clientY)
    if (!rafRef.current) rafRef.current = requestAnimationFrame(autoScroll)
  }
  const onHandleUp = () => end(false)
  const onHandleCancel = () => end(true)

  // ── keyboard: the handle is a button; ↑/↓ move its row one place, Home/End to the ends ──
  const onHandleKey = (e, id) => {
    const i = order.indexOf(id)
    let to = null
    if (e.key === 'ArrowUp') to = i - 1
    else if (e.key === 'ArrowDown') to = i + 1
    else if (e.key === 'Home') to = 0
    else if (e.key === 'End') to = order.length - 1
    if (to == null) return
    e.preventDefault()
    e.stopPropagation()   // the list's own arrow-key walk (Watchlists' keydown) must not also move the selection
    if (to < 0 || to >= order.length || to === i) return
    commit(moveId(order, i, to), id)
    haptic('selection')
  }
  // Keep the moved row's handle focused after a keyboard move (React re-renders the row in its new slot).
  const focusRef = useRef(null)
  useLayoutEffect(() => {
    const id = focusRef.current
    if (!id) return
    focusRef.current = null
    rowRefs.current.get(id)?.querySelector('[data-reorder-handle]')?.focus()
  })

  const rowH = dragRef.current?.h || 0
  return (
    <div className={styles.wrap} data-testid="watchlist-reorder">
      <div className={styles.bar}>
        <span className={styles.barText}>
          {sortNote || 'Drag the handles to reorder'}
        </span>
        <button type="button" className={styles.done} onClick={onDone} data-testid="watchlist-reorder-done">Done</button>
      </div>
      <div className={styles.status} role="status" aria-live="polite" data-failed={failed ? '' : undefined}>{status}</div>
      <ol ref={listRef} className={styles.list} aria-label={`Reorder ${listName}`}>
        {order.map((id, i) => {
          const it = byId.get(id)
          if (!it) return null
          const q = quoteFor ? quoteFor(it.sym) : null
          const price = fmtPrice(Number(q?.price))
          const chg = Number(q?.change_pct)
          const isDragged = drag && drag.id === id
          const shift = drag && !isDragged ? shiftFor(i, drag.from, drag.to, rowH) : 0
          const style = isDragged
            ? { transform: `translate3d(0, ${drag.dy}px, 0)` }
            : (shift ? { transform: `translate3d(0, ${shift}px, 0)` } : undefined)
          return (
            <li key={id} ref={(el) => { if (el) rowRefs.current.set(id, el); else rowRefs.current.delete(id) }}
              className={`${styles.row}${isDragged ? ' ' + styles.rowDragging : ''}${drag && !isDragged ? ' ' + styles.rowShifting : ''}`}
              style={style} data-reorder-row={it.sym}>
              {onRemove && (
                <button type="button" className={styles.remove} aria-label={`Remove ${it.sym}`} title={`Remove ${it.sym}`}
                  onClick={() => onRemove(it.sym)}>
                  <span aria-hidden="true">−</span>
                </button>
              )}
              <span className={styles.sym}>{it.display_sym || it.sym}</span>
              {it.name && <span className={styles.name}>{it.name}</span>}
              <span className={styles.quote}>
                {price && <span className={styles.price}>{price}</span>}
                {Number.isFinite(chg) && (
                  <span className={chg >= 0 ? styles.up : styles.down}>{`${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%`}</span>
                )}
              </span>
              <button type="button" className={styles.handle} data-reorder-handle=""
                aria-label={`Move ${it.sym}, position ${i + 1} of ${order.length}. Use the arrow keys to move it.`}
                onPointerDown={(e) => onHandleDown(e, id)}
                onPointerMove={onHandleMove}
                onPointerUp={onHandleUp}
                onPointerCancel={onHandleCancel}
                onLostPointerCapture={() => { if (dragRef.current) end(false) }}
                onKeyDown={(e) => { focusRef.current = id; onHandleKey(e, id) }}
                // touch-menu: not a menu -- this stops the long-press callout on the drag handle; the list's own menu is the long-press on its name
                onContextMenu={(e) => e.preventDefault()}>
                <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                  <path d="M2 4.5h12M2 8h12M2 11.5h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
