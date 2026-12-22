// ⭐ (2026-12-22, one pass per press) STATE THAT BELONGS TO A KEY.
//
// The chart body cleared per-symbol state with effects: `useEffect(() => { setActiveTool(null) }, [sym, tf])`. An
// effect runs AFTER the commit that changed the key, so every chart switch scheduled a second update of the body
// (one function with 867 hook calls) for a value that is nearly always null already.
//
// `useKeyedState(key, initial)` holds the value WITH the key it was written under. Under another key it reads
// `initial` in the very render that changed the key: no effect, no second render, and never a frame that shows the
// last symbol's value. A write is stored under the key of the newest render.
import { useCallback, useRef, useState } from 'react'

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
  const value = box.key === key ? box.value : initial
  const set = useCallback((next) => {
    setBox((prev) => {
      const k = keyRef.current
      const cur = prev.key === k ? prev.value : initialRef.current
      const v = typeof next === 'function' ? next(cur) : next
      // nothing to change: the same box, so React bails out (a box written under an older key already reads `initial`)
      return Object.is(v, cur) ? prev : { key: k, value: v }
    })
  }, [])
  return [value, set]
}
