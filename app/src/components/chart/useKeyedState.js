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
// EACH IS EXACTLY WHAT IT REPLACED (review of #6669, finding 2): `useState` itself, cleared by the effect it always had, written
// where that effect always stood (`useClearUnkeyed`), so "off" is the chart without this file. One answer per page load, so a
// component's hooks never change between its renders.
/* eslint-disable react-hooks/rules-of-hooks -- one answer per page load (above) */
import { useCallback, useEffect, useInsertionEffect, useRef, useState } from 'react'
import { pressOn } from './pressSwitches'

/**
 * @template T
 * @param {T | (() => T)} initial
 * @returns {[T, (next: T | ((cur: T) => T)) => void]}  the setter is one function for the component's life
 */
export function useQuietState(initial) {
  return pressOn('quietResets') ? useQuiet(initial) : useState(initial)
}
function useQuiet(initial) {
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
 * ⛔ With the switch off the key is not read: each caller also clears it with `useClearUnkeyed`.
 */
export function useKeyedState(key, initial = null) {
  return pressOn('quietResets') ? useKeyed(key, initial) : useState(initial)
}
/**
 * The switch off: the effect that cleared a keyed state when its key changed, written at ITS OWN PLACE among the component's
 * effects (an effect's place decides what it runs before and after). With the switch on there is no effect.
 */
export function useClearUnkeyed(clear, deps) {
  if (!pressOn('quietResets')) useEffect(clear, deps)   // eslint-disable-line react-hooks/exhaustive-deps -- the caller's deps, as they were
}
function useKeyed(key, initial) {
  // THE KEY'S EPOCH: one more each time the key changes. A value belongs to the epoch it was written in, not to the
  // key's text, so it does not come back when a later render returns to an earlier key (AAA, armed -> BBB -> AAA reads
  // `initial`, as the clearing effect left it).
  // ⛔ (review of #6669, finding 3) COUNTED FROM THE LAST COMMITTED KEY, AND KEPT ONLY BY A COMMIT. A render only READS it: React
  // may throw a render of another key away (an interrupted or suspended transition), and the epoch that render had moved
  // cleared the state of the key still on screen: a selected drawing let go, a popover closed. Written in an insertion effect,
  // which runs before every layout effect of the commit, children's included, so a setter called from one finds its own key.
  const shownRef = useRef(null)   // { key, epoch } of the last commit
  if (shownRef.current === null) shownRef.current = { key, epoch: 0 }
  const epoch = shownRef.current.key === key ? shownRef.current.epoch : shownRef.current.epoch + 1
  useInsertionEffect(() => { shownRef.current = { key, epoch } }, [key, epoch])
  const [box, setBox] = useState(() => ({ epoch, value: initial }))
  const initialRef = useRef(initial)
  initialRef.current = initial
  // the box last written (see useQuietState: only the setter moves it)
  const writtenRef = useRef(box)
  const value = box.epoch === epoch ? box.value : initial
  const set = useCallback((next) => {
    const prev = writtenRef.current
    const e = shownRef.current.epoch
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
