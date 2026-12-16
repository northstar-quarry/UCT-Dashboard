// app/src/components/chart/liveUiQueue.js
//
// ⭐⭐ (2026-12-15, the low-end rig in a LIVE session: within 60 ms 14.5% of switches against 30.6% in a quiet session on the
// same PC) ON A MEASURED SLOW DEVICE THE LIVE QUOTE READOUTS RE-RENDER AT MOST ONCE PER LIVE_UI_CADENCE_MS, AND NEVER IN FRONT
// OF A SWITCH. The live prices tell their React readers (the watchlist rows, the chart headers, the legends) from the stream's
// message task (lib/priceStreamManager), the REST poll's answer (hooks/livePriceStore) and every bar tick
// (hooks/useRealtimeBarPrices): each tell re-renders every reader of that feed, synchronously. At ~4x CPU those renders landed
// inside the switches' input -> paint windows (LoAF, mapped to source: the stream's publish and its trailing throttle 37 ms
// per typed switch, 5-7 ms per arrow and click), and the key or click that came next waited behind them.
// This is the gate those stores ask first (lib/liveUiGate, the entry chunk's slot; pressBoard.js installs it with its probe:
// a measured slow device, or a page starving transitions). While the probe answers true a readout's tell is QUEUED (one per
// listener: a listener queued twice runs once, reading its store as it stands) and every queued tell runs together in ONE
// task, inside one `flushSync` (one render), no sooner than LIVE_UI_CADENCE_MS after the last flush, once the page is
// input-quiet (boardVisibility.whenInputQuiet: no press waiting, the last key / pointer / wheel HIDDEN_QUIET_MS old; bounded
// by HIDDEN_GATE_MAX_MS).
// ⛔ NOTHING ABOUT THE DATA CHANGES: every store takes its quotes the moment they arrive (a render for any other reason reads
// them), a DATA listener (`fn.liveData`: the bar store's live feed, the candle's tick fallback) is never held, and a flush
// tells each held reader to read the newest values. Only WHEN the readouts re-render moves.
// (fast PC: the probe answers false, the gate takes nothing, every store tells at once exactly as before)
import { flushSync } from 'react-dom'
import { whenInputQuiet } from './boardVisibility'
import { setLiveUiGate } from '../../lib/liveUiGate'
import { LIVE_UI_CADENCE_MS } from '../../utils/streamStatus'

const _now = () => Date.now()   // the input-quiet rule's clock (boardVisibility.whenInputQuiet)
let _probe = () => false
const _q = new Set()
let _timer = null
let _quiet = null
let _lastFlush = -Infinity
let _firstQueuedAt = null
// (the rig: window.__uctLiveUiTell) tells the gate `held`, held tells already waiting (`coalesced`), `flushes`, and the longest
// a held tell waited (`maxWaitMs`); `slow`: the probe's answer now. No member data.
const _stats = { held: 0, coalesced: 0, flushes: 0, maxWaitMs: 0, get slow() { return liveUiSlowNow() } }
try { if (typeof window !== 'undefined') window.__uctLiveUiTell = _stats } catch { /* no window */ }

/** Does the installed probe call this page slow now? */
export function liveUiSlowNow() { try { return !!_probe() } catch { return false } }
export function liveUiQueueStats() { const { held, coalesced, flushes, maxWaitMs } = _stats; return { slow: liveUiSlowNow(), held, coalesced, flushes, maxWaitMs } }

function _flush() {
  _quiet = null
  const now = _now()
  _lastFlush = now
  if (_firstQueuedAt != null) _stats.maxWaitMs = Math.max(_stats.maxWaitMs, Math.round(now - _firstQueuedAt))
  _firstQueuedAt = null
  const fns = [..._q]
  _q.clear()
  _stats.flushes += 1
  // ONE render for every held reader: their updates (store re-reads, setStates) batch and commit here, in this task
  let ran = false
  const all = () => { ran = true; for (const fn of fns) { try { fn() } catch { /* one reader never stops the others */ } } }
  try { flushSync(all) } catch { if (!ran) all() }
}
function _arm() {
  if (_timer != null || _quiet) return
  const wait = Math.max(0, _lastFlush + LIVE_UI_CADENCE_MS - _now())
  _timer = setTimeout(() => { _timer = null; _quiet = whenInputQuiet(_flush) }, wait)
}

/** The gate (lib/liveUiGate): hold the readout tell `fn` (true) or leave it to the caller, told at once (false). */
export function liveUiGateTake(fn) {
  if (typeof fn !== 'function' || fn.liveData) return false
  if (!_q.size && !liveUiSlowNow()) return false
  if (_q.has(fn)) _stats.coalesced += 1
  else { _stats.held += 1; _q.add(fn) }
  if (_firstQueuedAt == null) _firstQueuedAt = _now()
  _arm()
  return true
}

/** (pressBoard.js) install the gate with the slow-device probe `isSlow: () => boolean`. */
export function installLiveUiQueue(isSlow) {
  _probe = typeof isSlow === 'function' ? isSlow : () => false
  setLiveUiGate(liveUiGateTake)
}

export function __resetLiveUiQueueForTests() {
  if (_timer != null) clearTimeout(_timer)
  if (_quiet) _quiet()
  _timer = null; _quiet = null; _lastFlush = -Infinity; _firstQueuedAt = null
  _q.clear()
  _stats.held = 0; _stats.coalesced = 0; _stats.flushes = 0; _stats.maxWaitMs = 0
}
