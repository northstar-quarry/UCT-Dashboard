// ⭐ (2026-12-22, one pass per press) STATE THAT A CHART SWITCH DOES NOT HAVE TO RENDER TWICE FOR.
//
// Measured with the render-cause probe (app/scripts/render-cause-probe.mjs) on production's build: a cold chart switch ran the
// chart body (one function with 867 hook calls) three times per chart before its paint. One pass was the press. The
// others were started by state writes made in the passive phase of that pass:
//   - per-symbol state cleared by an effect: `useEffect(() => { setActiveTool(null) }, [sym, tf])`;
//   - "clear it if it is set" written as an updater: `setState((prev) => (prev === null ? prev : null))`.
// Seventeen such writes ran per chart per switch, nearly all of them writing the value already held. React drops a
// write of the same value WITHOUT rendering only while the component has nothing else pending; with anything pending
// (a transition, an update of the pass before) each one schedules a render of the whole body, which then finds nothing
// changed. Two tools, so the write is never made:
//
// `useKeyedState(key, initial)`: the value belongs to the key it was written under. When the key changes it reads
// `initial` in the very render that changed it: no effect, no second render, and never a frame that shows the last
// symbol's value. It does not come back if the key later returns (each change of key is a new epoch).
//
// `useQuietState(initial)`: useState whose setter calls React only when the value changes. It compares with the value
// last WRITTEN (kept in a ref that only the setter moves), which is the value React's queue will end on, so skipping an
// equal write can never change the outcome, whatever is still pending.
//
// ⭐ (2026-12-28, press design B item 4) Brought in from PR #5868 / #6015, behind `uct.press.quietResets` (pressSwitches.js). OFF,
// each is what it replaced: a plain state, cleared by an effect when its key changes. One answer per page load, so a component's
// hooks never change between its renders.
import { useCallback, useEffect, useRef, useState } from 'react'
import { pressOn } from './pressSwitches'

/**
 * @template T
 * @param {T | (() => T)} initial
 * @returns {[T, (next: T | ((cur: T) => T)) => void]}  the setter is one function for the component's life
 */
export function useQuietState(initial) {
  const quiet = pressOn('quietResets')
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
  return [value, quiet ? set : setValue]
}

/**
 * @template T
 * @param {string} key      what the value belongs to (the chart's symbol and timeframe)
 * @param {T} [initial]     what a key nothing was written under reads (compared by identity: pass a primitive or a constant)
 * @returns {[T, (next: T | ((cur: T) => T)) => void]}  the setter is one function for the component's life
 */
export function useKeyedState(key, initial = null) {
  // eslint-disable-next-line react-hooks/rules-of-hooks -- one answer per page load (pressSwitches.js)
  return pressOn('quietResets') ? useKeyed(key, initial) : useCleared(key, initial)
}
/** The switch off: the effect every one of these replaced. */
function useCleared(key, initial) {
  const [value, set] = useState(initial)
  useEffect(() => { set(initial) }, [key])   // eslint-disable-line react-hooks/exhaustive-deps -- cleared when its key changes, only then
  return [value, set]
}
function useKeyed(key, initial) {
  // THE KEY'S EPOCH: one more each time the key changes. A value belongs to the epoch it was written in, not to the
  // key's text, so it does not come back when a later render returns to an earlier key (AAA, armed -> BBB -> AAA reads
  // `initial`, as the clearing effect left it).
  const epochRef = useRef(0)
  const keyRef = useRef(key)
  if (keyRef.current !== key) { keyRef.current = key; epochRef.current += 1 }
  const epoch = epochRef.current
  const [box, setBox] = useState(() => ({ epoch, value: initial }))
  const initialRef = useRef(initial)
  initialRef.current = initial
  // the box last written (see useQuietState: only the setter moves it)
  const writtenRef = useRef(box)
  const value = box.epoch === epoch ? box.value : initial
  const set = useCallback((next) => {
    const prev = writtenRef.current
    const e = epochRef.current
    const cur = prev.epoch === e ? prev.value : initialRef.current
    const v = typeof next === 'function' ? next(cur) : next
    // nothing to change (a box written in an older epoch already reads `initial`): React is not called
    if (Object.is(v, cur)) return
    const nextBox = { epoch: e, value: v }
    writtenRef.current = nextBox
    setBox(nextBox)
  }, [])
  return [value, set]
}
