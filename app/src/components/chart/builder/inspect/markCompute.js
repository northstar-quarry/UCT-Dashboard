// app/src/components/chart/builder/inspect/markCompute.js
//
// ⭐ H5 — the ONE output-reading path the marks are checked through (`engine/headlessCompute.js::
// computeHeadless`, the lane router the chart computes by), loaded on demand: it brings the engine's
// headless export, which a window with no marks never needs (the reason Inspect a bar loads it lazily).
//
// ⛔ BEHIND THE MEMBER-SCRIPT GATE. That export carries the runtime lane (a member's own script), so it
// is loaded only where a member's script may run at all (`memberPaneEnabled()`, the rail in
// `engine/__tests__/memberPaneGate.test.js`). Where it may not, every mark is "not checked here" with
// that reason, never passed and never held.
import { useEffect, useState } from 'react'
import { memberPaneEnabled } from '../../engine/memberPaneGate'

let loaded = null
let pending = null

/** What the marks read where the engine that checks them is not switched on: a refusal, by name. */
const UNAVAILABLE = Object.freeze(() => ({
  outputs: null,
  refusal: { message: 'the check runs on the engine that runs member scripts, which is not switched on here' },
}))

/** A promise of `computeHeadless` (or of the named refusal, where the gate is off). */
export function loadMarkCompute() {
  if (!memberPaneEnabled()) return Promise.resolve(UNAVAILABLE)
  if (!pending) {
    pending = import('../../engine/headlessCompute.js').then((m) => { loaded = m.computeHeadless; return loaded })
      .catch((err) => { pending = null; throw err })
  }
  return pending
}

/** ⛔ (TERM-033, 2026-12-02) What the marks read when the engine's chunk FAILED to load (a network error, a deploy that
 *  removed the old chunk): a refusal that says so. Before, the three callers wrote `loadMarkCompute().catch(() => null)`,
 *  and a failed load read "the check is still loading" for good. */
export const LOAD_FAILED = Object.freeze(() => ({
  outputs: null,
  refusal: { message: 'the check could not be loaded (a network error); close and open it again' },
}))

/** `computeHeadless` if it has loaded, the named refusal where the gate is off, else `null` (loading). */
export const markComputeNow = () => (memberPaneEnabled() ? loaded : UNAVAILABLE)

/** The check once loaded, starting the load while `active`; `null` until then; LOAD_FAILED when the load failed (review
 *  of #3769: the hook swallowed it, and ExpectationsPanel / DrawRulePanel / the Studio read "still loading" for good).
 *  ⛔ A failed load is NOT kept: when the hook goes inactive (DrawRulePanel's <details> closed, BuilderSheet's marks gone)
 *  it is dropped for what is true now (the engine, if another caller loaded it; else null), so "close and open it again"
 *  asks again (`loadMarkCompute` forgets a failed load). A fresh mount asks again too. */
export function useMarkCompute(active) {
  const [fn, setFn] = useState(() => markComputeNow())
  useEffect(() => {
    if (!active) {
      if (fn === LOAD_FAILED) setFn(() => markComputeNow())
      return undefined
    }
    if (fn) return undefined
    let live = true
    loadMarkCompute().then((f) => { if (live) setFn(() => f) }, () => { if (live) setFn(() => LOAD_FAILED) })
    return () => { live = false }
  }, [active, fn])
  return fn
}
