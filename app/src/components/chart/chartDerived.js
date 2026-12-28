// app/src/components/chart/chartDerived.js
//
// ─── THE PER-BAR ARRAYS STOCKCHART DERIVES FROM ITS BARS, AS PURE FUNCTIONS ─────────────────────────────
//
// Each of these was the body of a `useMemo` in StockChart.jsx, moved here unchanged so that ONE function
// answers both askers: the chart's own memo, and the neighbor-frames preparer (`useNeighborFrames.js`),
// which asks the same question of the next row's bars in idle time and files the answer under that bars
// array (`neighborFrames.deriveFrom`). Every input a body read from the component is now an argument;
// `p` is plain values only, so it can be named by content (`stableSig`).
//
// `times` (optional) is `neighborFrames.chartTimesFor(bars, adjustTime)`: `adjustTime(bars[i].t)` for
// every i, built once. Absent, each body converts each bar itself, exactly as it always did.

import { drawnInRth, keepRthBars, rthRowCount } from './barTime'
import { foldOffGridBars } from './offGridBars'

const timeAt = (bars, i, adjustTime, times) => (times ? times[i] : adjustTime(bars[i].t))

// ─── ⭐⭐ WHAT IS ALREADY DERIVED IS KEPT (2026-11-29, the chart's boot garbage, lane B) ─────────────────────────
//
// Measured on production (dd7570ee4c, /charts m1: two charts and a list): one open allocated ~1,000 MB and kept ~100 MB,
// and ~116 MB of the garbage was these functions building a fresh `{time, ...}` object for EVERY bar of EVERY array the
// chart was handed. The derived arrays are filed by the identity of the bars array (neighborFrames.deriveFrom), and every
// data phase of one open hands a NEW array (the device copy, the network answer, its tail, the deeper history, the
// re-cut), on the front and the hidden double-buffer layers: 6-10 full re-derives of 8k-16k rows per chart per open, of
// rows nearly all of which were already derived, the same numbers.
//
// So each function takes `priors`: arrays it (the same function, the same parameters) built before. The one that already
// holds this row set is picked by content (`pickPrior`: a probed row must be exactly what this call would build), and the
// walk then reuses an earlier point object for a row whenever that object is EXACTLY the point this call would build for
// it (`sameAt`: every field, by Object.is, and no field it would not have). Otherwise the row is built, as always. A tail
// answer builds its new rows, a deeper answer its older ones, a split re-adjustment exactly the rows whose prices moved,
// a palette change every row.
//
// ⛔ CORRECTNESS NEVER DEPENDS ON WHICH PRIOR IS PICKED, OR ON ALIGNMENT. A reused object is one whose every field equals
// what the full derive builds for that row from these inputs, so the output equals a full re-derive, element by element;
// a wrong prior (another symbol, an older basis) only means fewer rows are reused. Every value is still computed for
// every row (the same arithmetic, in the same order: a running sum is still summed over every bar); only the objects are
// not built again. ⛔ A point object is never written after it is built (the chart writes its tail into a COPY of the
// array, StockChart `ohlcData`), which is what makes sharing one between two arrays safe.
// Rails: chartDerived.reuse.test.js (points built per phase; equality with a full derive over random append / prepend /
// patch / rescale sequences).

// ⛔ (review of #3208) A SHARED POINT IS NEVER WRITTEN, AND EVERY BUILD ENFORCES IT. One point object can now sit in the
// arrays of several phases, layers and charts, so an in-place write would change a sibling chart's picture. Every point
// these functions build is frozen: such a write throws (strict mode) where it is made, in a rail, instead of silently
// corrupting a sibling. Kept on in production too, by the review's rule (freeze only if it costs <= 1 ms per 8k rows):
// measured 0.17 ms per 8,000 points (Node 24 / V8, best of 30), against 0.05 ms to build them.
// Rail: chartDerived.reuse.test.js ('a write to a built or a REUSED point throws').
let _freeze = true
/** Tests: force the freeze on / off (null: on). */
export function __setFreezePointsForTests(v) { _freeze = v === null || v === undefined ? true : !!v }
/** Are handed-out points frozen in this build? */
export function pointsFrozen() { return _freeze }

const _rowStats = { built: 0, reused: 0, compared: 0 }
/** Points built and reused by the functions below (a live object: read it, never write it). */
export function derivedRowStats() { return _rowStats }
export function __resetDerivedRowStatsForTests() { _rowStats.built = 0; _rowStats.reused = 0; _rowStats.compared = 0 }

const _same = Object.is

/** Index of the row whose key is `k` in rows 0..n-1 keyed by `keyAt` (ascending), or -1. */
function _findKey(n, keyAt, k) {
  let lo = 0, hi = n - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const km = keyAt(mid)
    if (km === k) return mid
    if (km < k) lo = mid + 1
    else if (km > k) hi = mid - 1
    else return -1   // incomparable keys (mixed types): no alignment
  }
  return -1
}

/**
 * The prior (an earlier output of the same function and parameters) that already holds these rows: the first (callers
 * pass the newest first) one of whose probed points (its middle, its last but one, its first) is exactly what this call
 * builds for the row of the same time. null when none is (another symbol, another basis): every row is built.
 */
export function pickPrior(priors, n, keyAt, sameAt) {
  if (!priors || !n) return null
  for (const cand of priors) {
    if (!Array.isArray(cand) || !cand.length) continue
    const m = cand.length
    for (const p of [m >> 1, m - 2, 0]) {
      if (p < 0 || p >= m) continue
      const o = cand[p]
      const i = o && typeof o === 'object' ? _findKey(n, keyAt, o.time) : -1
      if (i >= 0 && sameAt(o, i)) return cand
    }
  }
  return null
}

/**
 * Rows 0..n-1: the prior's point for the row of the same time when it is exactly the one `build(i)` would make
 * (`sameAt(o, i)`), else `build(i)`. Both series ascend by time; a key out of order only costs a reuse.
 */
// ⚡ (2026-11-30, the flip's in-render derivations: the neighbor preparer's arrays were filed under the bars it read, and
// the flip found a NEW bars array of the same row) THE SOURCE ROWS OF EACH OUTPUT (`_srcOf`, a handful of arrays, never
// rows). When the prior's source holds THIS call's row (and the row before it: a point may read its predecessor) as the
// very same object, the prior's point is this one: a frozen store / legacy row is never changed in place (adapter
// `_legacyCopy`), so nothing about it is compared or recomputed. A new snapshot of the same row then costs an identity
// read per row and a build per CHANGED row.
const _srcOf = new WeakMap()   // output array -> the source rows it was built from
function _indexOfT(rows, t) {
  let lo = 0, hi = rows.length - 1
  while (lo <= hi) {
    const m = (lo + hi) >> 1
    const x = rows[m]?.t
    if (x === t) return m
    if (x < t) lo = m + 1; else if (x > t) hi = m - 1; else return -1
  }
  return -1
}
function _walk(n, keyAt, prior, sameAt, build, src = null) {
  const out = []
  const m = prior ? prior.length : 0
  let j = 0, built = 0
  // the identity fast path: the prior's own source, aligned on this source's first row
  const ps = prior && src ? _srcOf.get(prior) : null
  const off = ps && ps.length === m && n ? _indexOfT(ps, src[0]?.t) : -1
  for (let i = 0; i < n; i++) {
    let o = null
    if (off >= 0) {
      const k = i + off
      if (k < m && ps[k] === src[i] && (i > 0 ? ps[k - 1] === src[i - 1] : k === 0)) o = prior[k]
    }
    if (o === null && j < m) {
      _rowStats.compared += 1
      const k = keyAt(i)
      while (j < m && prior[j].time < k) j++
      if (j < m && prior[j].time === k && sameAt(prior[j], i)) o = prior[j]
    }
    if (o === null) { o = build(i); if (_freeze) Object.freeze(o); built += 1 }
    out.push(o)
  }
  _rowStats.built += built
  _rowStats.reused += n - built
  if (src) _srcOf.set(out, src)
  return out
}

/** Rows derived from `n` bars with reuse from `priors` (see above); `src`: the rows themselves (the identity fast path,
 *  for a point that reads only its own row and the one before it). */
function _derive(n, keyAt, priors, sameAt, build, src = null) {
  return _walk(n, keyAt, pickPrior(priors, n, keyAt, sameAt), sameAt, build, src)
}

/**
 * StockChart `sessionBars`: an off-grid bar folded into its bucket (intraday), and the regular session
 * only when extended hours are off. The SAME array when the series is already clean.
 * @param {{intradayLike: boolean, isIntraday: boolean, showExtended: boolean, tf: string}} p
 */
export function sessionBarsOf(bars, p) {
  if (!bars || !p.intradayLike) return bars
  // An off-grid bar (trade-time stamped, e.g. 16:35:50 beside 16:35:00) is never its
  // own candle — folded into its bucket. Same array when the series is clean.
  const gridBars = p.isIntraday ? foldOffGridBars(bars, p.tf, { showExtended: p.showExtended }) : bars
  if (p.showExtended) return gridBars
  // Regular session = 09:30 to the day's close (13:00 on an NYSE half-day): barTime.isRthBar.
  // The same array when every bar already is (the server's rth answer): no 45,000-row copy.
  return keepRthBars(gridBars)
}

/**
 * ⭐ (2026-12-27, reviews of #6607 / #6613) THE STORE'S ROWS AS THIS VIEW DRAWS THEM: `{ n, first }`, the count of the rows
 * of `bars` that sessionBarsOf keeps for view `p`, and the first of them (null: none). A regular-hours view of an intraday
 * key that also holds pre- and post-market rows (5m / 15m, the 1h 'session' grid: ~41% drawn, data/barStore/prefetch
 * `_viewRows`) draws only its regular-session rows (barTime.drawnInRth, the rule rthRowCount and keepRthBars use): the
 * store's RAW rows compared with the rows the chart draws never agree there, so a press waiting for "the rows the store holds
 * drawn" waited out its whole bound. Any other view: every row. (An off-grid row folded into its bucket is counted here; it
 * only ever makes the count larger than the chart's, never the first row older.)
 */
export function viewRowsOf(bars, p) {
  const rows = Array.isArray(bars) ? bars : []
  if (!p?.intradayLike || p.showExtended) return { n: rows.length, first: rows[0] ?? null }
  let first = null
  for (let i = 0; i < rows.length; i++) { if (drawnInRth(rows[i])) { first = rows[i]; break } }
  return { n: first ? rthRowCount(rows) : 0, first }
}

/**
 * StockChart `ohlcData`, its per-bar part: one candle point per bar, and on the sunrise canvas an INSIDE
 * BAR (its whole high–low within the previous bar's, wicks included) painted solid black. The tail
 * (session preview, load-anchor seeds) is applied by the chart over a COPY, never over this array.
 */
export function ohlcBaseOf(displayBars, sunrise, adjustTime, times = null, priors = null) {
  // Sunrise: an INSIDE BAR (its whole high–low sits within the PREVIOUS bar's
  // high–low, wicks included) is painted solid black regardless of direction.
  // Data-level (uses displayBars directly) so it's deterministic for every bar,
  // including today's developing bar. The net-change paint wrapper preserves an
  // explicit color, so this black survives.
  const inside = (i) => {
    if (!sunrise || i < 1) return false
    const cur = displayBars[i], prev = displayBars[i - 1]
    return cur.h != null && cur.l != null && prev.h != null && prev.l != null && cur.h <= prev.h && cur.l >= prev.l
  }
  const keyAt = (i) => timeAt(displayBars, i, adjustTime, times)
  const build = (i) => {
    const b = displayBars[i]
    const time = keyAt(i)
    return inside(i)
      ? { time, open: b.o, high: b.h, low: b.l, close: b.c, color: '#000000', borderColor: '#000000', wickColor: '#000000' }
      : { time, open: b.o, high: b.h, low: b.l, close: b.c }
  }
  const sameAt = (o, i) => {
    const b = displayBars[i]
    if (!_same(o.open, b.o) || !_same(o.high, b.h) || !_same(o.low, b.l) || !_same(o.close, b.c) || !_same(o.time, keyAt(i))) return false
    return inside(i)
      ? o.color === '#000000' && o.borderColor === '#000000' && o.wickColor === '#000000'
      : !('color' in o) && !('borderColor' in o) && !('wickColor' in o)
  }
  return _derive(displayBars.length, keyAt, priors, sameAt, build, displayBars)
}

/**
 * StockChart `closeData`. Per-segment green/red for line & area in net-change / open-close modes; one
 * colour (and every non-line/area type, and a breadth line) stays a plain value series.
 * @param {{plain: boolean, mode: string, up: string, down: string}} p
 */
export function closeDataOf(displayBars, p, adjustTime, times = null, priors = null) {
  const keyAt = (i) => timeAt(displayBars, i, adjustTime, times)
  if (p.plain) {
    return _derive(displayBars.length, keyAt, priors,
      (o, i) => _same(o.value, displayBars[i].c) && _same(o.time, keyAt(i)) && !('color' in o) && !('lineColor' in o),
      (i) => ({ time: keyAt(i), value: displayBars[i].c }), displayBars)
  }
  // up / down: net change against the PREVIOUS bar's close (none for the first bar), or close against open
  const colAt = (i) => {
    const b = displayBars[i]
    let up
    if (p.mode === 'netchange') {
      const prevClose = i > 0 ? displayBars[i - 1].c : null
      up = prevClose == null ? true : b.c >= prevClose
    } else up = (b.o != null) ? b.c >= b.o : true
    return up ? p.up : p.down
  }
  return _derive(displayBars.length, keyAt, priors,
    (o, i) => {
      if (!_same(o.value, displayBars[i].c) || !_same(o.time, keyAt(i)) || !('color' in o) || !('lineColor' in o)) return false
      const col = colAt(i)
      return _same(o.color, col) && _same(o.lineColor, col)
    },
    // `color` is read by LineSeries, `lineColor` by AreaSeries — set both.
    (i) => { const col = colAt(i); return { time: keyAt(i), value: displayBars[i].c, color: col, lineColor: col } }, displayBars)
}

/** O(n) HVC detection via monotonic deque — replaces O(n × lookback) slice+spread (StockChart `hvcSet`). */
export function computeHVC(bars) {
  const hvcSet = new Set()
  const lb = Math.min(252, bars.length - 1)
  const startIdx = Math.max(20, lb)
  if (startIdx >= bars.length) return hvcSet
  // Monotonic decreasing deque: front holds index of max volume in window.
  // (2026-11-29) Two typed arrays with a head index, not an object per bar plus `shift()`: the same deque, no garbage.
  const dIdx = new Int32Array(bars.length)
  const dVol = new Float64Array(bars.length)
  let head = 0, tail = 0   // live entries are [head, tail)
  // Pre-fill deque with bars before the check window
  for (let i = 0; i < startIdx; i++) {
    const vol = bars[i].v || 0
    while (tail > head && dVol[tail - 1] <= vol) tail--
    dIdx[tail] = i; dVol[tail] = vol; tail++
  }
  for (let i = startIdx; i < bars.length; i++) {
    const windowStart = Math.max(0, i - lb)
    // Expire elements outside the lookback window
    while (tail > head && dIdx[head] < windowStart) head++
    const vol = bars[i].v || 0
    // Front of deque = max of [windowStart .. i-1] (prior bars only)
    if (tail > head && vol > dVol[head]) hvcSet.add(bars[i].t)
    // Maintain decreasing invariant
    while (tail > head && dVol[tail - 1] <= vol) tail--
    dIdx[tail] = i; dVol[tail] = vol; tail++
  }
  return hvcSet
}

/**
 * StockChart `volData`: one volume point per bar, coloured like the candles (net change or open-close),
 * gold for the highest-volume-ever bar, the legacy HVC gold for a 52-week volume high.
 * @param {{blank: boolean, upC: string, downC: string, netChange: boolean, dwm: boolean, liveVol: number, bold: boolean}} p
 */
export function volDataOf(bars, p, hvcSet, volExtremes, adjustTime, times = null, priors = null) {
  const keyAt = (i) => timeAt(bars, i, adjustTime, times)
  // blankVolume (breadth): feed the series WHITESPACE (time-only points). Nothing
  // draws, and a scale with no values renders no axis labels — so no flat 0-line and
  // no "0" tag, while the pane itself is still reserved. See the blankVolume prop.
  if (p.blank) {
    return _derive(bars.length, keyAt, priors,
      (o, i) => _same(o.time, keyAt(i)) && !('value' in o) && !('color' in o),
      (i) => ({ time: keyAt(i) }))
  }
  const upC = p.upC
  const downC = p.downC
  const gold = '#e6b800'
  const lastIdx = bars.length - 1
  // Up/down follows the SAME rule as the candles: net change (close vs the
  // PREVIOUS close) when colorByNetChange is on, else close-vs-open. This is
  // why a gap-up-then-fade day (AEHR +22% on the day but red open→close) shows
  // a GREEN volume bar — it's up on net change. First bar has no prior close.
  const colorAt = (i) => {
    const b = bars[i]
    if (volExtremes?.goldTimes.has(b.t)) return gold      // HVE / HV1 bars → gold
    if (!p.bold && hvcSet.has(b.t)) return 'rgba(201,168,76,0.9)'   // legacy HVC highlight
    const prevC = i > 0 ? bars[i - 1].c : b.o
    const isUp = p.netChange ? (b.c >= prevC) : (b.c >= b.o)
    return isUp ? upC : downC
  }
  // Developing (last) bar: prefer the live feed volume when it's ahead of the
  // fetched value (intraday volume only grows), so the pane tracks the
  // watchlist in real time. Historical bars keep their own volume.
  // Overlay the live DAY volume ONLY on D/W/M (where the developing bar spans
  // the whole day). On intraday the day total is NOT the bucket's volume.
  const valueAt = (i) => {
    const b = bars[i]
    const useLiveDayVol = p.dwm && Number.isFinite(p.liveVol) && p.liveVol > (b.v || 0)
    return (i === lastIdx && useLiveDayVol) ? p.liveVol : b.v
  }
  return _derive(bars.length, keyAt, priors,
    (o, i) => 'value' in o && _same(o.value, valueAt(i)) && _same(o.time, keyAt(i)) && _same(o.color, colorAt(i)),
    (i) => ({ time: keyAt(i), value: valueAt(i), color: colorAt(i) }))
}

/**
 * StockChart `volExtremes`: the highest-volume-ever bar across `bars`, as `{goldTimes: Set([its t])}`, or null when
 * there is none or it falls outside [entryDate, exitDate] (either bound absent = open).
 */
export function volExtremesOf(bars, entryDate, exitDate) {
  if (!bars?.length) return null
  return volExtremesFromHve(highestVolumeBar(bars), entryDate, exitDate)
}
/** The highest-volume bar of `bars` (the earliest of equal volumes), or null: volExtremesOf's walk (2026-12-12: shared with
 *  the tick's tail derivation, tailDerive.hveTail). */
export function highestVolumeBar(bars) {
  let hve = null
  if (Array.isArray(bars)) for (const b of bars) if (b.v != null && (!hve || b.v > hve.v)) hve = b
  return hve
}
/** volExtremesOf's answer from its highest-volume bar: null outside [entryDate, exitDate] (either bound absent = open). */
export function volExtremesFromHve(hve, entryDate, exitDate) {
  const inYear = b => (!entryDate || b.t >= entryDate) && (!exitDate || b.t <= exitDate)
  if (!hve || !inYear(hve)) return null
  return { goldTimes: new Set([hve.t]) }
}

/** StockChart `volMaData`: the smooth N-SMA line for the volume pane. */
export function volMaDataOf(bars, period, adjustTime, times = null, priors = null) {
  // the running sum over every bar, in the order it always ran (add the bar, then drop the one `period` back), so each
  // value is the very float a walk from the first bar gives; only the point objects come from `priors`
  const n = bars.length
  const first = period - 1
  if (!Number.isInteger(period) || period < 1) return _volMaWalk(bars, period, adjustTime, times)   // the walk it always was
  if (n <= first) return []
  const sums = new Float64Array(n - first)
  let sum = 0
  for (let i = 0; i < n; i++) {
    sum += bars[i].v || 0
    if (i >= period) sum -= bars[i - period].v || 0
    if (i >= first) sums[i - first] = sum / period
  }
  const keyAt = (k) => timeAt(bars, k + first, adjustTime, times)
  return _derive(n - first, keyAt, priors,
    (o, k) => _same(o.value, sums[k]) && _same(o.time, keyAt(k)),
    (k) => ({ time: keyAt(k), value: sums[k] }))
}

/** The volume average's walk as it always ran (a period that is not a whole number >= 1 is never one the chart asks). */
function _volMaWalk(bars, period, adjustTime, times) {
  const out = []
  const q = []
  let sum = 0
  for (let i = 0; i < bars.length; i++) {
    const v = bars[i].v || 0
    q.push(v); sum += v
    if (q.length > period) sum -= q.shift()
    if (q.length === period) out.push({ time: timeAt(bars, i, adjustTime, times), value: sum / period })
  }
  return out
}
