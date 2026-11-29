// app/src/components/chart/builder/inspect/markCompute.js
//
// ⭐ H5 — the ONE output-reading path the marks are checked through (`engine/headlessCompute.js::
// computeHeadless`, the lane router the chart computes by), loaded on demand: it brings the engine's
// headless export, which a window with no marks never needs (the reason Inspect a bar loads it lazily).
import { useEffect, useState } from 'react'

let loaded = null
let pending = null

/** A promise of `computeHeadless`. */
export function loadMarkCompute() {
  if (!pending) {
    pending = import('../../engine/headlessCompute.js').then((m) => { loaded = m.computeHeadless; return loaded })
      .catch((err) => { pending = null; throw err })
  }
  return pending
}

/** `computeHeadless` if it has loaded, else `null`. */
export const markComputeNow = () => loaded

/** `computeHeadless` once loaded, starting the load while `active`; `null` until then. */
export function useMarkCompute(active) {
  const [fn, setFn] = useState(() => loaded)
  useEffect(() => {
    if (!active || fn) return undefined
    let live = true
    loadMarkCompute().then((f) => { if (live) setFn(() => f) }).catch(() => {})
    return () => { live = false }
  }, [active, fn])
  return fn
}
