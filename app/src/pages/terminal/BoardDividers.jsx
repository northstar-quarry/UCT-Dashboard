// UCT Terminal — the board's resize handles (gap audit C7). One `role="separator"` per line where two
// panels meet (boardLayout.dividersOf), placed on the grid's own `--bl-x<k>` / `--bl-y<k>` variables.
//
// ⛔ A DRAG RENDERS NOTHING. While the pointer moves, the new tracks are written straight onto the
// grid element's CSS variables (`gridVars`), so no panel re-renders and none remounts; the board is
// saved ONCE, on release (`onCommit`). No animation frame loop: one style write per pointer event.
// Keyboard: the arrow keys along the divider's axis move it 2% (Shift: 10%), Home / End and a
// double-click put that direction back to even. Desktop only: the shell does not mount this on a
// phone, and the stylesheet hides it on the tablet tier, where panels stack.
import { useEffect, useRef } from 'react'
import { dividersOf, edgeRange, evenTracks, gridVars, placeEdge, roundTracks } from './boardLayout'
import styles from './BoardDividers.module.css'

const STEP = 2
const BIG_STEP = 10
const KEYS = { col: ['ArrowLeft', 'ArrowRight'], row: ['ArrowUp', 'ArrowDown'] }

function edgeAt(tracks, k) {
  return tracks.slice(0, k).reduce((s, x) => s + x, 0)
}

export default function BoardDividers({ gridRef, arrangement, tracks, onCommit }) {
  const drag = useRef(null)
  const dividers = dividersOf(arrangement)
  // A board that changes under a drag (a count key, a sheet) leaves no listener behind.
  useEffect(() => () => drag.current?.abort(), [])

  const writeVars = (next) => {
    const el = gridRef.current
    if (!el) return
    for (const [k, v] of Object.entries(gridVars(arrangement, next))) el.style.setProperty(k, v)
  }

  const commit = (axis, list) => {
    const t = roundTracks(list)
    writeVars({ ...tracks, [axis]: t })
    onCommit?.(axis, t)
  }

  const onPointerDown = (e, d) => {
    if (e.button !== 0 && e.pointerType !== 'touch') return
    const el = gridRef.current
    const rect = el?.getBoundingClientRect?.()
    if (!rect || rect.width <= 0 || rect.height <= 0) return
    e.preventDefault()
    const axis = d.axis === 'col' ? 'c' : 'r'
    const target = e.currentTarget
    try { target.setPointerCapture?.(e.pointerId) } catch { /* not captured: window listeners still follow */ }
    const state = { axis, k: d.k, rect, start: tracks[axis], cur: tracks[axis], target }
    const move = (ev) => {
      const at = axis === 'c'
        ? ((ev.clientX - rect.left) / rect.width) * 100
        : ((ev.clientY - rect.top) / rect.height) * 100
      if (!Number.isFinite(at)) return
      state.cur = placeEdge(state.start, d.k, at)
      writeVars({ ...tracks, [axis]: state.cur })
      target.setAttribute('aria-valuenow', String(Math.round(edgeAt(state.cur, d.k))))
    }
    const stop = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      el.removeAttribute('data-resizing')
      drag.current = null
    }
    const end = (ev) => {
      stop()
      if (ev.type === 'pointercancel') { writeVars(tracks); return }
      const t = roundTracks(state.cur)
      if (t.every((x, i) => x === state.start[i])) { writeVars(tracks); return }
      commit(axis, t)
    }
    state.abort = stop
    drag.current = state
    el.setAttribute('data-resizing', d.axis)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
  }

  const onKeyDown = (e, d) => {
    const axis = d.axis === 'col' ? 'c' : 'r'
    const list = tracks[axis]
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      commit(axis, evenTracks(list.length))
      return
    }
    const [back, fwd] = KEYS[d.axis]
    if (e.key !== back && e.key !== fwd) return
    e.preventDefault()
    const step = (e.shiftKey ? BIG_STEP : STEP) * (e.key === fwd ? 1 : -1)
    const next = placeEdge(list, d.k, edgeAt(list, d.k) + step)
    if (next.every((x, i) => x === list[i])) return
    commit(axis, next)
  }

  const onDoubleClick = (d) => {
    const axis = d.axis === 'col' ? 'c' : 'r'
    commit(axis, evenTracks(tracks[axis].length))
  }

  return dividers.map((d) => {
    const axis = d.axis === 'col' ? 'c' : 'r'
    const list = tracks[axis]
    const at = Math.round(edgeAt(list, d.k))
    const range = edgeRange(list, d.k)
    const vertical = d.axis === 'col'
    const style = vertical
      ? { left: `var(--bl-x${d.k})`, top: `var(--bl-y${d.from})`, height: `calc(var(--bl-y${d.to}) - var(--bl-y${d.from}))` }
      : { top: `var(--bl-y${d.k})`, left: `var(--bl-x${d.from})`, width: `calc(var(--bl-x${d.to}) - var(--bl-x${d.from}))` }
    const word = vertical ? 'columns' : 'rows'
    return (
      <div
        key={`${d.axis}${d.k}-${d.from}`}
        role="separator"
        tabIndex={0}
        aria-orientation={vertical ? 'vertical' : 'horizontal'}
        aria-label={`Resize ${word} ${d.k} and ${d.k + 1}`}
        aria-valuenow={at}
        aria-valuemin={range.min}
        aria-valuemax={range.max}
        aria-valuetext={`${list[d.k - 1]}% and ${list[d.k]}%`}
        title={`Drag to resize. Arrow keys move it, Home or a double-click makes the ${word} even.`}
        className={`${styles.divider} ${vertical ? styles.col : styles.row}`}
        style={style}
        data-testid={`terminal-divider-${d.axis}-${d.k}-${d.from}`}
        onPointerDown={(e) => onPointerDown(e, d)}
        onKeyDown={(e) => onKeyDown(e, d)}
        onDoubleClick={() => onDoubleClick(d)}
      />
    )
  })
}
