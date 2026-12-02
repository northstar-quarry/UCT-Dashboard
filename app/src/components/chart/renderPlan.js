// Pure render-planning helpers for StockChart — the Phase-A "feel pass" core.
//
// Why this exists: updateChart() historically did a full setData() on EVERY
// series (candle + volume + every MA overlay + every indicator + markers) each
// time filteredBars got a new identity — which during market hours is every ~30s
// poll that carries a changed developing bar. That wholesale repaint of ~8 series
// twice a minute is the dominant "jumpy/child-built" tell.
//
// These functions are pure and unit-tested so the correctness-critical decision
// ("can I safely do an incremental last-bar update, or must I fully repaint?")
// lives outside the 6000-line component and can't silently regress. The bar `t`
// is treated as an OPAQUE key: intraday t is unix seconds, daily/weekly/monthly t
// is an ISO date string — equality is all we need, never arithmetic.

/**
 * Decide how to apply `nextBars` given what was last painted (`prevBars`).
 *
 * Returns { mode, lastBar? }:
 *   - 'noop':        structurally identical → paint nothing.
 *   - 'incremental': same length, same timestamps, and ONLY the last bar's
 *                    OHLCV differs → series.update(lastBar) + recompute the
 *                    overlay/indicator TAILS. `lastBar` is the new last bar.
 *   - 'full':        anything else (first paint, empty, length change, a rolled
 *                    last timestamp, or ANY interior/historical bar changed) →
 *                    full setData. Interior changes MUST be full: an incremental
 *                    last-bar update would leave a stale interior candle on screen
 *                    (a reconciliation correction to bar N-5 would be invisible).
 *
 * Correctness bias: when in any doubt, return 'full'. A needless full repaint is
 * a wasted frame; a wrong incremental update is a visible data bug.
 */
export function barsRenderPlan(prevBars, nextBars) {
  const n = nextBars ? nextBars.length : 0
  const p = prevBars ? prevBars.length : 0

  // First paint, a clear, or a length change → full (an APPEND of newer bars excepted: appendPlan below).
  if (n === 0) return { mode: 'full' }
  if (p === 0) return { mode: 'full' }
  if (p !== n) return n > p ? appendPlan(prevBars, nextBars) : { mode: 'full' }

  // Equal length: compare bar-by-bar. All bars except possibly the last MUST be
  // identical for an incremental update to be safe. Track whether the last bar
  // changed. Any interior difference forces 'full'.
  let lastChanged = false
  for (let i = 0; i < n; i++) {
    const a = prevBars[i]
    const b = nextBars[i]
    const same = a && b
      && a.t === b.t
      && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v
    if (same) continue
    if (i === n - 1) {
      // The differing bar is the last one. It only qualifies as an incremental
      // developing-bar update if the TIMESTAMP is unchanged (same bucket ticked);
      // a changed last timestamp means the bar rolled over → full (a plain
      // update() at the new time would spawn a phantom next to the old one).
      if (a && b && a.t === b.t) { lastChanged = true; continue }
      return { mode: 'full' }
    }
    // An interior bar differs: a restated tail of recent rows (same times) is written in place ('append' with
    // added 0, below); anything deeper must fully repaint.
    return appendPlan(prevBars, nextBars)
  }

  if (!lastChanged) return { mode: 'noop' }
  return { mode: 'incremental', lastBar: nextBars[n - 1] }
}

// ⭐ (2026-11-30, the random-flip run 46456411564: on 11 of 240 flips a 1m chart's series were set again 0.3-3.6 s after
// the flip, each adding exactly ONE row at the first trade of a new minute, and sometimes the view moved: MOV -4 bars,
// AIG -1) A BUCKET ROLL IS AN APPEND, NOT A NEW CHART. The store seals the minute that ended and the base grows by its
// newest row; this plan read every length change as 'full', so every series was set again (`setData`) and the pass's
// backfill re-anchor (StockChart: "the bar COUNT changed") moved the view. 'append' names the case so the chart writes
// the new rows with `update()` and leaves the view to the library, which follows the newest bar only when it was in
// view (its own `shiftVisibleRangeOnNewBar`) and otherwise holds the range.
// (2026-11-30, the noon profiles) ...and the same for a RESTATED TAIL: the feed's final of the minute that just closed
// changes the row BEFORE the forming bar (both are in the painted bars), an interior change this plan read as 'full'.
// Rows at the same times whose values moved, within the newest MAX_APPEND_ROWS, are written in place too.
/** At most this many newer rows count as an append (a minute feed catching up a few closed minutes), and at most this
 *  many newest rows may be restated in place; more is a reload. */
export const MAX_APPEND_ROWS = 8
const _barSame = (a, b) => !!a && !!b && a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v
const _later = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a > b : String(a) > String(b))
/** `next` is `prev` with at most its newest MAX_APPEND_ROWS rows restated at the same times (values moved), plus
 *  0..MAX_APPEND_ROWS newer rows in time order: { mode: 'append', added }. Anything else: { mode: 'full' }. */
function appendPlan(prev, next) {
  const p = prev.length
  const added = next.length - p
  if (added < 0 || added > MAX_APPEND_ROWS) return { mode: 'full' }
  let f = 0
  while (f < p && _barSame(prev[f], next[f])) f++
  if (p - f > MAX_APPEND_ROWS) return { mode: 'full' }
  for (let i = f; i < p; i++) if (!next[i] || !prev[i] || next[i].t !== prev[i].t) return { mode: 'full' }
  for (let i = p; i < next.length; i++) if (!next[i] || !_later(next[i].t, next[i - 1].t)) return { mode: 'full' }
  if (f === p && added === 0) return { mode: 'noop' }
  return { mode: 'append', added }
}

const _pointSame = (a, b) => {
  if (a === b) return true
  if (!a || !b) return false
  const ka = Object.keys(a)
  if (ka.length !== Object.keys(b).length) return false
  for (const k of ka) if (a[k] !== b[k]) return false
  return true
}
const _older = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a < b : String(a) < String(b))

/**
 * The `update()` calls that take ONE series from `prev` (the data it was last handed) to `next` (an append of it), or
 * null when only a full `setData` is correct. `held` (an array, or a function returning one: `series.data()`) is what
 * the series holds now: it may hold points newer than `prev`'s newest that the live writer put there since (the
 * developing bar, an average dragged out to it).
 *   - every point of `prev` but its newest MAX_APPEND_ROWS + 1 must be unchanged in `next`, and those at their own
 *     times: an indicator that redraws deeper history (a pivot confirmed, a lagging line's head) is set again in full;
 *   - each changed or new point is written with `update(p)` when it is not older than the newest point the series
 *     holds, else with `update(p, true)` (the library's historical update) and only for a time the series HOLDS: in
 *     lightweight-charts 5.2 a historical update at a time the series does not hold overwrites another row.
 * Returns [[point, historical], ...] (empty: nothing to write).
 */
export function appendSeriesOps(prev, next, held) {
  if (!Array.isArray(prev) || !Array.isArray(next) || !prev.length || next.length < prev.length) return null
  if (next.length - prev.length > MAX_APPEND_ROWS) return null
  const L = prev.length
  // the first point that moved: only the newest MAX_APPEND_ROWS + 1 may (the plan's restated tail and the newest), at
  // their own times (each held by the series: it was handed `prev`)
  let f = 0
  while (f < L && _pointSame(prev[f], next[f])) f++
  if (L - f > MAX_APPEND_ROWS + 1) return null
  const restated = new Set()
  for (let i = f; i < L; i++) {
    if (!next[i] || next[i].time !== prev[i].time) return null
    restated.add(prev[i].time)
  }
  const prevLast = prev[L - 1].time
  let rows = null
  try { rows = typeof held === 'function' ? held() : held } catch { rows = null }
  if (!Array.isArray(rows)) return null
  // the times the series holds newer than prev's newest (scanned from its end)
  const ahead = new Set()
  let newest = prevLast
  for (let i = rows.length - 1; i >= 0; i--) {
    const t = rows[i] && rows[i].time
    if (t == null || !_older(prevLast, t)) break
    ahead.add(t)
    if (_older(newest, t)) newest = t
  }
  const ops = []
  for (let i = Math.min(f, L - 1); i < next.length; i++) {
    const d = next[i]
    if (!d || d.time == null) return null
    if (i < L && _pointSame(prev[i], d)) continue
    if (!_older(d.time, newest)) { ops.push([d, false]); newest = d.time; continue }
    if (!restated.has(d.time) && !ahead.has(d.time)) return null
    ops.push([d, true])
  }
  return ops
}

/**
 * Cheap change-signature for a LightweightCharts line/area series ({time,value}[]).
 * Mirrors the proven index-pane guard already in StockChart.jsx: length + sampled
 * {time,value} at start/mid/end + an `extra` token for the settings that affect the
 * series (period, color mode, etc.). If a series' signature is unchanged since its
 * last draw, skip its setData — this stops overlays/indicators from being fully
 * re-uploaded on a repaint that didn't actually change their values.
 *
 * Not a hash of every point (that would defeat the purpose) — a sampled fingerprint.
 * Collisions are astronomically unlikely for real MA/indicator series and the cost
 * of a miss is one needless redraw, never a wrong chart.
 */
export function seriesSig(data, extra = '') {
  const len = data ? data.length : 0
  if (!len) return `0|${extra}`
  const first = data[0]
  const mid = data[len >> 1]
  const last = data[len - 1]
  return [
    len,
    first?.time, first?.value,
    mid?.time, mid?.value,
    last?.time, last?.value,
    extra,
  ].join('|')
}

// ⛔ (2026-11-30, rig run 46490868788: six lightweight-charts page errors "Value is null" in a Line renderer, production)
// A POINT THE LIBRARY CANNOT DRAW IS NEVER HANDED TO IT. A line point is `{time, value}` with a finite value, a bar point
// has finite open/high/low/close, and anything else is whitespace: `{time}` alone. `{time, value: null}` (an average or
// indicator with no value yet, mis-shaped) is accepted by setData/update and throws later, inside the library's draw.
const _fin = (x) => typeof x === 'number' && Number.isFinite(x)
function _undrawable(p) {
  if (!p || typeof p !== 'object') return false
  if ('value' in p) return !_fin(p.value)
  if ('open' in p || 'close' in p) return !(_fin(p.open) && _fin(p.high) && _fin(p.low) && _fin(p.close))
  return false
}
/** The point as the library may take it: itself, or `{time}` (whitespace) when its value is not a finite number. */
export function lwcSafePoint(p) {
  return _undrawable(p) ? { time: p.time } : p
}
/** The array as the library may take it: the SAME array when every point is drawable, else a copy with the undrawable
 *  points turned into whitespace. */
// ⚡ (2026-12-01, the 9-chart flip: this scan of every row of every series was ~6 ms of each press's task) A FROZEN array
// (every derived array the chart and the neighbour frames file is frozen: neighborFrames.deriveFrom) cannot change, so the
// answer is kept for it: an array checked once (by the preparer in idle time, or an earlier pass) is not scanned again.
const _safeArrays = new WeakSet()
const _safeStats = { scanned: 0, cached: 0 }
/** Rows scanned / arrays answered from the kept result (diagnostics, tests). A live object: read it, never write it. */
export function lwcSafeStats() { return _safeStats }
/** An array whose points are known drawable without a scan (a row source checked on its typed columns: derive/rowSource):
 *  `lwcSafeData` answers it as it is. ⛔ Only for an array that can never change (read-only or frozen). */
export function markLwcSafe(data) { if (data && typeof data === 'object') _safeArrays.add(data); return data }
export function lwcSafeData(data) {
  if (!Array.isArray(data)) return data
  if (_safeArrays.has(data)) { _safeStats.cached += 1; return data }
  let i = 0
  while (i < data.length && !_undrawable(data[i])) i++
  _safeStats.scanned += i
  if (i === data.length) { if (Object.isFrozen(data)) _safeArrays.add(data); return data }
  const out = data.slice()
  for (; i < out.length; i++) if (_undrawable(out[i])) out[i] = { time: out[i].time }
  return out
}
