// ⭐ (2026-12-22, one pass per press) STATE THAT A CHART SWITCH DOES NOT HAVE TO RENDER TWICE FOR.
//
// Measured with the render-cause probe (lib/renderCauseProbe.js) on production's build: a cold chart switch ran the
// chart body (one function with 867 hook calls) three times per chart before its paint. One pass was the press. The
// others were started by state writes made in the passive phase of that pass:
//   - per-symbol state cleared by an effect: `useEffect(() => { setActiveTool(null) }, [sym, tf])`;
//   - "clear it if it is set" written as an updater: `setState((prev) => (prev === null ? prev : null))`.
// Seventeen such writes ran per chart per switch, nearly all of them writing the value already held. React drops a
// write of the same value WITHOUT rendering only while the component has nothing else pending; with anything pending
// (a transition, an update of the pass before) each one schedules a render of the whole body, which then finds nothing
// changed. Two tools, so the write is never made:
//
// `useKeyedState(key, initial)`: the value is held WITH the key it was written under. Under another key it reads
// `initial` in the very render that changed the key: no effect, no second render, and never a frame that shows the last
// symbol's value. A write is stored under the key of the newest render.
//
// `useQuietState(initial)`: useState whose setter calls React only when the value changes. It compares with the value
// last WRITTEN (kept in a ref that only the setter moves), which is the value React's queue will end on, so skipping an
// equal write can never change the outcome, whatever is still pending.
import { useCallback, useRef, useState } from 'react'

/**
 * @template T
 * @param {T | (() => T)} initial
 * @returns {[T, (next: T | ((cur: T) => T)) => void]}  the setter is one function for the component's life
 */
export function useQuietState(initial) {
  const [value, setValue] = useState(initial)
  // the value last written (the first render: the initial one). ⛔ Never assigned from a later render: a render can
  // show an older value while a write is still pending, and comparing with THAT would drop a write that matters.
  const writtenRef = useRef(null)
  if (writtenRef.current === null) writtenRef.current = { v: value }
  const set = useCallback((next) => {
    const cur = writtenRef.current.v
    const v = typeof next === 'function' ? next(cur) : next
    if (Object.is(v, cur)) return
    writtenRef.current.v = v
    setValue(v)
  }, [])
  return [value, set]
}

/**
 * @template T
 * @param {string} key      what the value belongs to (the chart's symbol and timeframe)
 * @param {T} [initial]     what a key nothing was written under reads (compared by identity: pass a primitive or a constant)
 * @returns {[T, (next: T | ((cur: T) => T)) => void]}  the setter is one function for the component's life
 */
export function useKeyedState(key, initial = null) {
  const [box, setBox] = useState(() => ({ key, value: initial }))
  const keyRef = useRef(key)
  keyRef.current = key
  const initialRef = useRef(initial)
  initialRef.current = initial
  // the box last written (see useQuietState: only the setter moves it)
  const writtenRef = useRef(box)
  const value = box.key === key ? box.value : initial
  const set = useCallback((next) => {
    const prev = writtenRef.current
    const k = keyRef.current
    const cur = prev.key === k ? prev.value : initialRef.current
    const v = typeof next === 'function' ? next(cur) : next
    // nothing to change (a box written under an older key already reads `initial`): React is not called
    if (Object.is(v, cur)) return
    const nextBox = { key: k, value: v }
    writtenRef.current = nextBox
    setBox(nextBox)
  }, [])
  return [value, set]
}
