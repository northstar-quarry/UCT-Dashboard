// app/src/components/chart/flipReady.js
//
// ⭐⭐ (2026-11-28, COV-def-wm-arrows: presses 0-2 and 7-8 never moved the W+M board) CAN THIS CHART'S DOUBLE BUFFER FLIP
// TO `sym` NOW? The double buffer decides on the symbol the handoff RELEASES (useDoubleBuffer's `sym` is
// useSymbolHandoff's), so a press to the row its shadow already shows whole still waited behind the daily hold: a W/M hold
// that outlived the 3.2 s between presses was left for the next press, and the board never moved, though the shadow held
// the row. The handoff asks here first (sameTaskRoute): a row the shadow can flip to is shown at once, and the flip shows
// it. One probe per member (the token the widget's chart paints under), set by its useDoubleBuffer. A leaf.

const _probes = new WeakMap()
const _soon = new WeakMap()
const _waits = new WeakMap()

// ⚡ (2026-12-04, production, random row clicks on warm symbols: 18 of 64 decisions refused 'shadow-unreported', the
// hidden layer SET to the pressed row 26-62 ms before the click and still drawing it; the click threw that draw away and
// switched the front, 64-72 ms to pixels against a flip's 24-48) A ROW THE HIDDEN LAYER IS ALREADY DRAWING IS HELD FOR
// ITS REPORT. The handoff holds the row (the front stays whole, as in every other hold) until the layer's chart reports
// or FLIP_WAIT_MS passes, then releases it; the double buffer decides on the released row exactly as on any press (its
// own `decide`: a flip, or the normal switch). Nothing here decides a flip.
// WHY 40: the bar is pixels within 60 ms of the press. A flip released from a report (not from the click) is one commit
// of two class flips and the next frame, up to ~17 ms; so a report later than ~40 ms after the press cannot make the bar
// by flipping, and from there the hold only delays the normal switch (which misses it already: 64-72 ms). The layers
// refused were 26-62 ms into a draw that takes some tens of ms. Counted from the first request the chart left unshown
// (useSymbolHandoff `unshownSinceRef`), so presses faster than the wait never renew it.
export const FLIP_WAIT_MS = 40

// ⚡⚡ (2026-12-19, the flip's React render: ~60-70 ms of a flip at 3x CPU went to the board rendering the group symbol before
// the swap could paint) THE IMPERATIVE SWAP. `member`'s double buffer can SHOW the layer it proved for `sym` itself, in the
// press's own handler: the layers' visibility swapped in the DOM and on their handles, the board's React update following
// after the frame (hooks/handoffGroups.js decideGroupShow, pages/charts/ChartsWorkspace.jsx setGroupSym). `api.can(sym)`
// answers whether it would (pure); `api.apply(sym)` does it and answers true. Registered by useDoubleBuffer; a member
// without one is never swapped imperatively.
const _swaps = new WeakMap()
/** `member`'s double buffer swaps imperatively through `{ can(sym) -> boolean, apply(sym) -> boolean }`; null takes it away. */
export function setFlipSwap(member, api) {
  if (!member || typeof member !== 'object') return
  if (api && typeof api.can === 'function' && typeof api.apply === 'function') _swaps.set(member, api)
  else _swaps.delete(member)
}
/** Would `member`'s double buffer swap to `sym` now, by itself (a flip it proved, nothing that needs React to frame it)? */
export function flipSwapCan(member, sym) {
  if (!member || typeof member !== 'object' || !sym) return false
  const api = _swaps.get(member)
  if (!api) return false
  try { return api.can(sym) === true } catch { return false }
}
/** Swap `member`'s layers to `sym` now (only after flipSwapCan said yes, in the same task). True when it did. */
export function flipSwapApply(member, sym) {
  if (!member || typeof member !== 'object' || !sym) return false
  const api = _swaps.get(member)
  if (!api) return false
  try { return api.apply(sym) === true } catch { return false }
}

// ⚡⚡ (2026-12-28, the press profile, design A: at normal speed 22 of the 33 charts that refused a swap were refused 'stale',
// a re-render of the layer waiting in every one; that press threw the layer's draw away and rendered both widgets through
// React, three commits, 25 ms against a swap's 4) FRESHEN, THEN SWAP. `member`'s double buffer can bring a hidden layer that
// DREW the row, and is only behind the store, current in the press's own task, so the press swaps to it (setFlipSwap above).
// TWO PHASES, so a freshen is never paid for a press that then takes the React switch: `api.would(sym)` answers, rendering
// nothing, 'swap' (it swaps as it is), 'freshen' (refused 'stale' only, its re-render waiting, and every other check of the
// swap already says yes) or false; `api.run(sym)` freshens and answers whether the member now swaps. The group asks every
// member before it runs any (hooks/handoffGroups decideGroupShow: all swap, or none). Registered by useDoubleBuffer; the
// commit that deleted the first freshener (8b8813ddd3, 2026-12-02) deleted one that was followed by a React-rendered flip:
// the swap that needs no render came on 12-19.
const _freshens = new WeakMap()
/** `member`'s double buffer freshens through `{ would(sym) -> 'swap' | 'freshen' | false, run(sym, kind) -> boolean }`; null
 *  takes it away. `cost(sym) -> ms | null` (optional): what one freshen of it is estimated to cost (flipFreshenCost). */
export function setFlipFreshen(member, api) {
  if (!member || typeof member !== 'object') return
  if (api && typeof api.would === 'function' && typeof api.run === 'function') _freshens.set(member, api)
  else _freshens.delete(member)
}
/** Would `member` swap to `sym`: 'swap' (as it is), 'freshen' (once its drawn, stale hidden layer is brought current), or
 *  false (neither, or no freshener)? Renders nothing. */
export function flipFreshenWould(member, sym) {
  if (!member || typeof member !== 'object' || !sym) return false
  const api = _freshens.get(member)
  if (!api) return false
  try { const w = api.would(sym); return w === 'swap' || w === 'freshen' ? w : false } catch { return false }
}
/** Bring `member`'s hidden layer current for a press to `sym` (only after flipFreshenWould said 'freshen', in the same task).
 *  True when the member swaps now. `kind`: the press it is counted under ('click', 'arrow', 'typed'...), if the host said. */
export function flipFreshen(member, sym, kind = null) {
  if (!member || typeof member !== 'object' || !sym) return false
  const api = _freshens.get(member)
  if (!api) return false
  try { return api.run(sym, kind) === true } catch { return false }
}
/** What one freshen of `member` is estimated to cost, ms (its page's recent freshens); null: nobody can say (no freshener,
 *  no sample yet, a throw). The group adds them up before it freshens more than one chart in a press (handoffGroups). */
export function flipFreshenCost(member, sym) {
  if (!member || typeof member !== 'object') return null
  const api = _freshens.get(member)
  if (!api || typeof api.cost !== 'function') return null
  try { const c = api.cost(sym); return typeof c === 'number' && Number.isFinite(c) && c >= 0 ? c : null } catch { return null }
}

/** `member`'s double buffer answers flipReadyFor through `fn(sym) -> boolean`; null takes it away. `soon(sym) -> boolean`
 *  (optional) answers flipSoonFor. */
export function setFlipProbe(member, fn, soon = null) {
  if (!member || typeof member !== 'object') return
  if (typeof fn === 'function') _probes.set(member, fn)
  else _probes.delete(member)
  if (typeof fn === 'function' && typeof soon === 'function') _soon.set(member, soon)
  else _soon.delete(member)
}

/** Would `member`'s double buffer FLIP to `sym` if the handoff released it now (its own decision, asked early)? */
export function flipReadyFor(member, sym) {
  if (!member || typeof member !== 'object' || !sym) return false
  const fn = _probes.get(member)
  if (!fn) return false
  try { return fn(sym) === true } catch { return false }
}

/** ⛔ (2026-12-05) OFF UNLESS THIS BROWSER ASKS FOR IT. The hold is unmeasured in a browser: a press whose layer reports
 *  inside FLIP_WAIT_MS flips instead of switching, and one whose layer does not switches that much LATER than today. Which
 *  is more common on a real board is not known, so no member gets it until a production A/B says so: the key (read once
 *  a page) turns it on for the browser that set it, as `uct.hiddenQuiet.measure` does for the hidden layer's wait. */
export const FLIP_WAIT_MEASURE_KEY = 'uct.flipWait.measure'
let _flipWaitOn = null
export function flipWaitOn() {
  if (_flipWaitOn == null) { try { _flipWaitOn = typeof localStorage !== 'undefined' && localStorage.getItem(FLIP_WAIT_MEASURE_KEY) === '1' } catch { _flipWaitOn = false } }
  return _flipWaitOn
}
export function __resetFlipWaitForTests() { _flipWaitOn = null }

/** Is `member`'s hidden layer SET to `sym` (as a press to it would ask) and its chart yet to report it? */
export function flipSoonFor(member, sym) {
  if (!member || typeof member !== 'object' || !sym) return false
  if (!flipWaitOn()) return false
  const fn = _soon.get(member)
  if (!fn) return false
  try { return fn(sym) === true } catch { return false }
}

/** `cb` runs at each report of `member`'s hidden layer (noteFlipReport) until the returned stop is called. */
export function whenFlipReport(member, cb) {
  if (!member || typeof member !== 'object' || typeof cb !== 'function') return () => {}
  let set = _waits.get(member)
  if (!set) { set = new Set(); _waits.set(member, set) }
  set.add(cb)
  return () => { set.delete(cb) }
}
/** Is a handoff holding a row for `member`'s hidden layer's report now? */
export function flipAwaited(member) { return !!member && typeof member === 'object' && (_waits.get(member)?.size || 0) > 0 }
/** `member`'s hidden layer reported: the handoffs holding a row for it look again. */
export function noteFlipReport(member) {
  const set = member && typeof member === 'object' ? _waits.get(member) : null
  if (!set || !set.size) return
  for (const cb of [...set]) { if (!set.has(cb)) continue; try { cb() } catch { /* one waiter never stops the rest */ } }
}
