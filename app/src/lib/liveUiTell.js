// app/src/lib/liveUiTell.js
//
// ⭐⭐ (2026-12-15, the low-end rig in a LIVE session: within 60 ms 14.5% of switches against 30.6% in a quiet session on
// the same PC) ON A MEASURED SLOW DEVICE THE LIVE QUOTE READOUTS RE-RENDER AT MOST ONCE PER LIVE_UI_CADENCE_MS, AND NEVER
// IN FRONT OF A SWITCH. The live prices tell their React readers (the watchlist rows, the chart headers, the legends) from
// the stream's message task (lib/priceStreamManager), the REST poll's answer (hooks/livePriceStore) and every bar tick
// (hooks/useRealtimeBarPrices): each tell re-renders every reader of that feed, synchronously. At ~4x CPU those renders
// landed inside the switches' input -> paint windows (LoAF, mapped to source: the stream's publish and its trailing
// throttle 37 ms per typed switch, 5-7 ms per arrow and click), and the key or click that came next waited behind them.
// On such a device (the registered probe: pressBoard's slowPressDevice, or the page starving transitions,
// boardVisibility.transitionsStarve) a tell is QUEUED here instead: one per feed (`key`, the latest wins: every tell
// re-reads its store as it stands), flushed together in ONE task, no sooner than LIVE_UI_CADENCE_MS after the last
// flush, once the page is input-quiet (boardVisibility.whenInputQuiet: no press waiting, the last key / pointer / wheel
// HIDDEN_QUIET_MS old; bounded by HIDDEN_GATE_MAX_MS). Their React updates batch into one render.
// ⛔ NOTHING ABOUT THE DATA CHANGES: every store takes its quotes the moment they arrive (a render for any other reason
// reads them), the candle's data feed is told at once as before (priceStreamManager `{ data: true }`), and a flush tells
// every reader the newest values. Only WHEN the readouts re-render moves.
// (fast PC: no probe answers true, `liveUiTell` runs the tell at once, in the caller's task, exactly as before)
//
// ⛔ In the app's entry chunk (priceStreamManager and livePriceStore are): keep it this small. The probe is registered
// by pressBoard.js (the chart's and the list's chunk), so nothing of the slow-device rules loads here.

import { flushSync } from 'react-dom'
import { whenInputQuiet } from '../components/chart/boardVisibility'
import { LIVE_UI_CADENCE_MS } from '../utils/streamStatus'

let _probe = null
/** (pressBoard.js) the slow-device probe: `() => boolean`; null clears it. */
export function setLiveUiSlowProbe(fn) { _probe = typeof fn === 'function' ? fn : null }
/** Is this page a measured slow device now (the registered probe; none registered: no)? */
export function liveUiSlow() {
  try { return !!(_probe && _probe()) } catch { return false }
}

const _now = () => Date.now()   // the input-quiet rule's clock (boardVisibility.whenInputQuiet)
const _q = new Map()   // key -> the latest tell
let _timer = null
let _quiet = null
let _lastFlush = -Infinity
// (the rig: window.__uctLiveUiTell) tells run at `once`, tells `queued`, queued tells a newer one of the same feed
// replaced (`coalesced`), `flushes`, and the longest a queued tell waited (`maxWaitMs`). No member data.
const _stats = { once: 0, queued: 0, coalesced: 0, flushes: 0, maxWaitMs: 0, get slow() { return liveUiSlow() } }
let _firstQueuedAt = null
try { if (typeof window !== 'undefined') window.__uctLiveUiTell = _stats } catch { /* no window */ }
export function liveUiTellStats() { const { once, queued, coalesced, flushes, maxWaitMs } = _stats; return { slow: liveUiSlow(), once, queued, coalesced, flushes, maxWaitMs } }

function _flush() {
  _quiet = null
  const now = _now()
  _lastFlush = now
  if (_firstQueuedAt != null) _stats.maxWaitMs = Math.max(_stats.maxWaitMs, Math.round(now - _firstQueuedAt))
  _firstQueuedAt = null
  const fns = [..._q.values()]
  _q.clear()
  _stats.flushes += 1
  // ONE render for every feed's readers: their updates (store re-reads, setStates) batch and commit here, in this task
  let ran = false
  const all = () => { ran = true; for (const fn of fns) { try { fn() } catch { /* one reader never stops the others */ } } }
  try { flushSync(all) } catch { if (!ran) all() }
}
function _arm() {
  if (_timer != null || _quiet) return
  const wait = Math.max(0, _lastFlush + LIVE_UI_CADENCE_MS - _now())
  _timer = setTimeout(() => { _timer = null; _quiet = whenInputQuiet(_flush) }, wait)
}

/** Tell the live readouts of feed `key` (`fn` re-reads its store and tells its readers): at once on a fast device (with
 *  `sync`, committed at once: `flushSync`, as that caller always did); on a measured slow one, queued (the latest per
 *  key) and flushed with every other queued feed's in one input-quiet task, at most once per LIVE_UI_CADENCE_MS. */
export function liveUiTell(key, fn, { sync = false } = {}) {
  if (!_q.size && !liveUiSlow()) {
    _stats.once += 1
    if (!sync) { fn(); return }
    try { flushSync(fn) } catch { fn() }
    return
  }
  if (_q.has(key)) _stats.coalesced += 1
  else _stats.queued += 1
  if (_firstQueuedAt == null) _firstQueuedAt = _now()
  _q.set(key, fn)
  _arm()
}

export function __resetLiveUiTellForTests() {
  if (_timer != null) clearTimeout(_timer)
  if (_quiet) _quiet()
  _timer = null; _quiet = null; _lastFlush = -Infinity; _firstQueuedAt = null
  _q.clear(); _probe = null
  _stats.once = 0; _stats.queued = 0; _stats.coalesced = 0; _stats.flushes = 0; _stats.maxWaitMs = 0
}
