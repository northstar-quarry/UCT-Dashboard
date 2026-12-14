// app/src/components/chart/typedPace.js
//
// ⭐⭐ (2026-12-14, the slow-PC sweeps v2-20261214T0530Z / T0551Z at ~4x CPU: charts|typed 0 of 109 within 60 ms, p50 406 / 372;
// the normal PC's p50 32) ON A BUSY PAGE THE TYPED LANES' GATES ARE THE TYPIST'S OWN GAP, NOT A FIXED NUMBER OF MS.
// Every lane a keystroke starts waits a fixed time for the text to hold before it does its work: the device lane's name and
// its second and third reads (typedLocal TYPED_LOCAL_SETTLE_MS, 80), the host's linked reads (TYPED_EXACT_HOLD_MS, 40), the
// candidate pool (TYPED_CANDIDATES_DEBOUNCE_MS, 70), the origin asks (TYPED_ORIGIN_HOLD_*), the typed intent of a text that
// IS a ticker (none), the settled name of ChartPane handleTypedIntent (80). Those numbers are below a fast PC's gap between
// keys and so a prefix typed through never reaches them. At ~4x the keys arrived 97-105 ms apart (35 ms nominal: each key
// cost ~70 ms of main thread), past EVERY gate, so EVERY prefix (G, GL on the way to GLD) did all of it: its linked device
// reads (the worker's queue held up to 109 waiting reads at Enter), its server warms and their JSON, and its NAME: the hidden
// layers' urgent re-target, a chart draw per linked chart (toSet 285-500 ms) landing in front of the next key and of Enter.
// So 98 of 106 typed charts' flip decisions (T0551Z) found the hidden layer on another row or still drawing, and the switch
// waited behind the very work the prefixes had started.
//
// The rule: once the typist's recent gap between text changes (the median of the last TYPED_PACE_GAPS, a gap longer than
// TYPED_PACE_PAUSE_MS is a pause and not counted) is at least TYPED_PACE_MIN_GAP_MS AND the page is busy (a long frame
// during the typing, or a measured slow device: the probe pressBoard installs), a gate of `base` ms waits
// max(base, min(TYPED_PACE_MAX_MS, gap x TYPED_PACE_FACTOR)) instead: longer than the gap, so a prefix typed through starts
// nothing and the text the member stops on starts everything once. Otherwise (a fast typist on any device, any typist on a
// quiet page, no probe installed: every page without charts) every gate is exactly its base: nothing changes there.
//
// One module-level clock per page: the search notes each text change (SymbolSearch, before any lane reads a gate), the lanes
// ask `typedGateMs(base)` when they arm their timers. No dependency: the search's chunk stays as it was.

/** A gate is stretched to this multiple of the typist's gap. */
export const TYPED_PACE_FACTOR = 1.3
/** A gap shorter than this never stretches a gate (a fast typist: the fixed gates already outlast the gap). */
export const TYPED_PACE_MIN_GAP_MS = 70
/** The longest a gate is stretched to. */
export const TYPED_PACE_MAX_MS = 240
/** A gap longer than this is a pause, not the typist's pace (not counted). */
export const TYPED_PACE_PAUSE_MS = 600
/** How many recent gaps the pace is the median of. */
export const TYPED_PACE_GAPS = 3

const _clock = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
let _now = _clock
let _busy = null
let _lastText = null
let _lastAt = -Infinity
const _gaps = []
const _stats = { notes: 0, stretched: 0 }

/** Install the page's busy probe (pressBoard: a long frame during the typing, or a measured slow device). `gapMs` is the
 *  typist's pace, so the probe can look back over the typing itself. None installed: never busy. */
export function setTypedPaceBusyProbe(fn) { _busy = typeof fn === 'function' ? fn : null }

/** A search opened: the text starts again (the pace measured so far is the device's, and is kept). */
export function resetTypedText() { _lastText = null; _lastAt = -Infinity }

/** The search's text is `text` now. A change from the last one is a keystroke: its gap is the typist's pace. */
export function noteTypedText(text, at = _now()) {
  const t = String(text ?? '')
  if (t === _lastText) return
  const gap = at - _lastAt
  if (_lastText !== null && gap >= 0 && gap <= TYPED_PACE_PAUSE_MS) {
    _gaps.push(gap)
    if (_gaps.length > TYPED_PACE_GAPS) _gaps.splice(0, _gaps.length - TYPED_PACE_GAPS)
  }
  _lastText = t
  _lastAt = at
  _stats.notes += 1
}

/** The typist's recent gap between text changes (ms, the median of the last TYPED_PACE_GAPS), or null before one. */
export function typedPaceGap() {
  if (!_gaps.length) return null
  const s = _gaps.slice().sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

/** How long ago the text last changed (ms; Infinity before the first). */
export function msSinceTypedText(at = _now()) { return _lastAt === -Infinity ? Infinity : Math.max(0, at - _lastAt) }

/** The gate a typed lane of `base` ms waits now: `base`, or on a busy page whose typist's gap is at least
 *  TYPED_PACE_MIN_GAP_MS, longer than that gap (capped at TYPED_PACE_MAX_MS, never shorter than `base`). */
export function typedGateMs(base) {
  const b = Number.isFinite(base) && base > 0 ? base : 0
  const gap = typedPaceGap()
  if (gap == null || gap < TYPED_PACE_MIN_GAP_MS) return b
  let busy = false
  try { busy = !!(_busy && _busy(gap)) } catch { busy = false }
  if (!busy) return b
  const g = Math.max(b, Math.min(TYPED_PACE_MAX_MS, Math.ceil(gap * TYPED_PACE_FACTOR)))
  if (g > b) _stats.stretched += 1
  return g
}

/** Is a gate stretched now (a busy page, a slow typist)? (`typedGateMs` of 0 is more than 0) */
export function typedPaceStretched() { return typedGateMs(0) > 0 }

/** (rails, the rig) text changes noted, gates stretched, and the pace now. */
export function typedPaceStats() { return { ..._stats, gap: typedPaceGap(), gaps: _gaps.slice() } }
try { if (typeof window !== 'undefined') window.__uctTypedPace = { stats: typedPaceStats } } catch { /* no window */ }

/** Tests: a clean clock (and an injected one). */
export function __resetTypedPaceForTests({ now = null } = {}) {
  _now = typeof now === 'function' ? now : _clock
  _lastText = null; _lastAt = -Infinity; _gaps.length = 0; _stats.notes = 0; _stats.stretched = 0
}
