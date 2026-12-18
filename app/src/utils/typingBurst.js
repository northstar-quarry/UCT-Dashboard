// app/src/utils/typingBurst.js
//
// ⭐ (2026-12-19, switch lever A + lever 4: the slow-PC rig's 190 ms before a typed Enter that did not flip was 98% busy; about
// 60 ms of it was server answers and device copies of OTHER symbols (list warms, prefetch), and the typed name's own device read
// waited ~250 ms behind them) A TYPING BURST: from the first key of a ticker search until Enter (or Escape, Tab, a pointer
// press) or TYPING_BURST_QUIET_MS with no new text. While it runs, work that is not the member's typing waits for its end:
//   - a server answer for a key no chart shows, of a symbol the text cannot become (data/barStore/network `_send`),
//   - the device client's background reads not sent yet (data/deviceStore/client),
//   - a device copy of a SUPERSEDED name (told earlier in the burst, and the text no longer starts it) for a key no chart
//     shows is not applied at all (data/barStore/persist `_deviceHit`): the device's cache keeps it for a later look.
// ⛔ NOTHING IS DROPPED BUT THE SUPERSEDED COPY'S APPLY: every deferred answer and read runs once the burst ends, in order,
// after the paint that follows the end (afterPaint). Live ticks are never deferred here (they do not pass through these
// doors), nor anything for a key a chart shows, nor anything for a name the text can still become.
// ⭐ THE COUNTERS (the rig: window.__uctTypedBurst.last, the burst that ended last): ms of store dispatches during the burst
// by kind (server answer / device copy / lake / other) x the symbol's class (typed / prefix / other) x lane (typing / list /
// chart), and how many answers and reads waited. Counting only.
import { afterPaint } from './afterPaint'

/** A burst ends this long after its text last changed. */
export const TYPING_BURST_QUIET_MS = 300
/** The longest one burst defers anything (a member typing on and on: work goes on in the gaps after this). */
export const TYPING_BURST_MAX_MS = 4000

const _perf = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
let _now = _perf
let _setT = (fn, ms) => setTimeout(fn, ms)
let _clearT = (t) => clearTimeout(t)
let _afterPaint = (fn) => afterPaint(fn)

let _on = false
let _startAt = 0
let _text = ''
let _names = new Set()      // names told in this burst (typed lanes): a superseded one is among them
let _quietTimer = null
let _maxTimer = null
const _waiters = []          // what waits for the end: [fn]
let _cur = null
let _last = null
let _bound = false

function _newBurst() { return { startedAt: Math.round(_now()), keys: 0, ms: {}, n: {}, deferredAnswers: 0, heldReads: 0, skippedCopies: 0 } }

/** Is a typing burst running now? */
export function typingBurstActive() { return _on }

/** The symbol's class in the running burst: 'typed' (the text can become it), 'prefix' (a name told earlier in this burst the
 *  text no longer starts), 'other'; null when no burst runs. */
export function typingBurstClassOf(sym) {
  if (!_on) return null
  const s = String(sym || '').trim().toUpperCase()
  if (!s) return 'other'
  if (_text && s.startsWith(_text)) return 'typed'
  if (_names.has(s)) return 'prefix'
  return 'other'
}

/** Does `sym`'s work wait for the burst's end? (a burst runs and the text cannot become it) */
export function typingBurstDefers(sym) { const c = typingBurstClassOf(sym); return c === 'prefix' || c === 'other' }

/** Is `sym` a superseded name of the running burst? */
export function typingBurstSuperseded(sym) { return typingBurstClassOf(sym) === 'prefix' }

/** `fn` runs once no burst runs: now (synchronously) when none does, else after the end's paint. Returns a cancel. */
export function whenTypingBurstOver(fn) {
  if (typeof fn !== 'function') return () => {}
  if (!_on) { fn(); return () => {} }
  const w = { fn }
  _waiters.push(w)
  return () => { const i = _waiters.indexOf(w); if (i >= 0) _waiters.splice(i, 1) }
}
/** A promise of the burst's end (resolved at once when none runs). */
export function typingBurstOver() { return _on ? new Promise((resolve) => { whenTypingBurstOver(resolve) }) : Promise.resolve() }

function _bindInput() {
  if (_bound || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
  _bound = true
  const end = (e) => {
    if (!_on) return
    if (e.type === 'keydown' && !(e.key === 'Enter' || e.key === 'Escape' || e.key === 'Tab')) return
    endTypingBurst(e.type === 'keydown' ? e.key.toLowerCase() : 'pointer')
  }
  try { window.addEventListener('keydown', end, { capture: true }) } catch { /* no window */ }
  try { window.addEventListener('pointerdown', end, { capture: true }) } catch { /* no window */ }
}

/** The search's text is `text` now (typedPace.noteTypedText): a burst starts, or goes on. */
export function noteTypingText(text) {
  const t = String(text ?? '').trim().toUpperCase()
  _bindInput()
  if (!_on) {
    if (!t) return
    _on = true
    _startAt = _now()
    _names = new Set()
    _cur = _newBurst()
    _clearT(_maxTimer)
    _maxTimer = _setT(() => { _maxTimer = null; endTypingBurst('max') }, TYPING_BURST_MAX_MS)
  }
  _text = t
  _cur.keys += 1
  _clearT(_quietTimer)
  _quietTimer = _setT(() => { _quietTimer = null; endTypingBurst('quiet') }, TYPING_BURST_QUIET_MS)
}

/** A typed lane told `sym` (a top name, a guess) in this burst: once the text no longer starts it, it is superseded. */
export function noteTypingName(sym) {
  if (!_on) return
  const s = String(sym || '').trim().toUpperCase()
  if (s) _names.add(s)
}

/** The burst ends (Enter, Escape, Tab, a pointer press, the quiet or the bound): what waited runs after the next paint. */
export function endTypingBurst(why = 'end') {
  if (!_on) return
  _on = false
  _clearT(_quietTimer); _quietTimer = null
  _clearT(_maxTimer); _maxTimer = null
  if (_cur) { _cur.endedAt = Math.round(_now()); _cur.why = why; _cur.ms = _round(_cur.ms); _last = _cur }
  _cur = null
  _text = ''
  _names = new Set()
  const ws = _waiters.splice(0)
  if (!ws.length) return
  const run = () => { for (const w of ws) { try { w.fn() } catch { /* one waiter never stops the rest */ } } }
  try { _afterPaint(run) } catch { run() }
}

function _round(m) { const o = {}; for (const k of Object.keys(m)) o[k] = Math.round(m[k] * 10) / 10; return o }

/** (counters) a store dispatch of `kind` for `sym` took `ms`; `shown`: a chart subscribes the key. */
export function noteBurstWork(kind, sym, ms, shown = false) {
  if (!_on || !_cur || !(ms >= 0)) return
  const cls = typingBurstClassOf(sym) || 'other'
  const lane = shown ? 'chart' : cls === 'other' ? 'list' : 'typing'
  const k = `${kind}:${cls}:${lane}`
  _cur.ms[k] = (_cur.ms[k] || 0) + ms
  _cur.n[k] = (_cur.n[k] || 0) + 1
}
/** (counters) an answer waited for the end / a background read was held / a superseded copy was not applied */
export function noteBurstDeferred(what) {
  if (!_on || !_cur) return
  if (what === 'answer') _cur.deferredAnswers += 1
  else if (what === 'read') _cur.heldReads += 1
  else if (what === 'copy') _cur.skippedCopies += 1
}

/** (the rig) the running burst and the one that ended last; times are this page's performance.now(). */
export function typingBurstStats() { return { on: _on, cur: _cur ? { ..._cur, ms: _round(_cur.ms), text: _text } : null, last: _last } }
try { if (typeof window !== 'undefined') window.__uctTypedBurst = { stats: typingBurstStats, get last() { return _last }, get on() { return _on } } } catch { /* no window */ }

/** Tests: a clean state, with injected clocks. */
export function __resetTypingBurstForTests({ now = null, setT = null, clearT = null, afterPaint: ap = null } = {}) {
  _clearT(_quietTimer); _clearT(_maxTimer)
  _now = typeof now === 'function' ? now : _perf
  _setT = typeof setT === 'function' ? setT : (fn, ms) => setTimeout(fn, ms)
  _clearT = typeof clearT === 'function' ? clearT : (t) => clearTimeout(t)
  _afterPaint = typeof ap === 'function' ? ap : (fn) => afterPaint(fn)
  _on = false; _startAt = 0; _text = ''; _names = new Set(); _quietTimer = null; _maxTimer = null
  _waiters.length = 0; _cur = null; _last = null; _bound = false
}
