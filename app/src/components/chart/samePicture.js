// app/src/components/chart/samePicture.js
//
// ⚡⚡ (2026-12-29, the chart-speed sprint, "misses": on a normal PC the hidden layer's 'stale' was the largest reason a
// press left the swap; 74 refusals in five 1x tickets, and in 86 of 109 refused charts every bar DRAWN was equal)
// THE SAME PICTURE FROM OTHER ROWS. `flipDecision` proves a hidden layer current by comparing the rows it was HANDED with
// the rows the store holds now. A device pack holds regular-hours rows only; the server's first answer holds the whole
// day; the store joins them, and a regular-hours chart drops every pre- and post-market row before it draws
// (chartDerived.sessionBarsOf). So the arrays differ by rows no such chart draws. This module compares what is DRAWN:
// both arrays from the newest row back, the rows a regular-hours view drops skipped (barTime.isRthBar, half days
// included), every other bar compared t / o / h / l / c / v.
//
// It is asked only after the rules by whole array have said 'stale' (doubleBuffer flipDecision), and its answer is shown
// as the `tail` flip is: the layer's waiting re-render runs after the paint (boardVisibility `showsCurrent === 'tail'`).
// ⛔ SO THAT RE-RENDER MAY CHANGE NO PIXEL, and two things have to hold:
//   1. THE CHART READS NOTHING BUT THE ROWS IT DRAWS. The chart says so itself, in its layer report: `rowsBack`, how many
//      rows back of a bar its studies read (historyLookback, fail closed: null for a script, a server study, another
//      symbol, a comparison, a custom header stat...). null: refused ('reads'). A script reads the newest bar's forming
//      flag, which arrives with the server's answer.
//   2. THE ROWS IT DRAWS ARE THE SAME. Either every drawn row of both arrays is equal ('whole': whatever a study adds up,
//      it adds up the same rows), or the newest ones are and only older rows differ: then the equal ones must cover the
//      view (`need`), the previous session (the previous day's levels) and the studies' reach, and the bar of the highest
//      volume held (drawn gold on /charts) must not move into or out of them ('gold').
// Never asked of: the extended-hours or 24-hour view, D / W / M, a custom timeframe, a replay cutoff, a date anchor.
//
// ⛔ A regular-session row OFF THE GRID is folded into its bucket before it is drawn (offGridBars): refused, not folded
// here. An off-grid row outside the session folds into a bucket outside the session (09:30 and the close are bucket
// starts on every grid), so it is dropped either way.
//
// ⭐ A VOLUME RESTATED BY AT MOST 0.5% (SAME_VOLUME), on a bar that is not the newest, IS THE SAME PICTURE. The server's
// closed bars are restated overnight on about a quarter of intraday series, by 0.0009% of a bar's volume typically and
// 0.074% at most, so a browser holding Saturday's rows on Monday differed from the answer in volumes alone. ⛔ This is the
// one thing the late catch-up may move: a volume bar by at most 0.5% of its own height (under a pixel up to 200 px), its
// average and the VWAP by less. The prices are exact, and the gold bar must be the same bar on both sides.
//
// COST: the walk stops at the rows the picture needs (`max`: the view, two sessions, the studies' reach), whatever the arrays
// hold, and a pair is walked once: remembered by the arrays' identity (doubleBuffer `_eqMemo`'s reason: a bar array is one
// revision, never written again). Older rows are read for their volume alone, for the gold bar. Rails: samePicture.test.js.
import { isRthBar } from './barTime'
import { offGrid } from './offGridBars'
import { sessionRows } from './historyLookback'
import { VIEW_LOOKBACK_ROWS } from './paintLog'
import { pressSamePictureOn } from './pressSwitch'

/** The longest array asked about (doubleBuffer BARS_EQUAL_MAX): a longer one is refused. */
export const SAME_PICTURE_MAX = 60_000
/** The native intraday timeframes: the only ones whose rows are a key's own rows cut to the session. */
const TFS = new Set(['1', '5', '15', '30', '60'])

/** How far a closed bar's volume may have been restated, as a share of the larger one. */
export const SAME_VOLUME = 0.005
const _volumeNear = (a, b) => a > 0 && b > 0 && Math.abs(a - b) <= SAME_VOLUME * Math.max(a, b)

const _memo = new WeakMap()   // now -> WeakMap(drawn -> walk)
const _stats = { let: 0, refused: 0, walks: 0, memo: 0, near: 0 }
const _why = {}
/** What the rule did, per PRESS (noteDecision): `let` presses it swapped, `refused` presses it did not; the two together
 *  are the presses the whole-array rules refused. `walks` / `memo`: pairs walked, asks answered from memory. `near`: pairs walked
 *  that hold a volume restated within SAME_VOLUME. A live object
 *  (window.__uctDoubleBuffer.samePicture; numbers alone, what the measuring rigs keep of a counter object). */
export function samePictureStats() { return _stats }
/** The refused presses by reason (window.__uctDoubleBuffer.samePictureWhy; 'after': the same picture, another rule refused). */
export function samePictureWhy() { return _why }
/** One press decided: `let` (swapped by this rule) or the reason it was left 'stale'. */
export function noteSamePicture(swapped, why = null) {
  if (swapped) { _stats.let += 1; return }
  _stats.refused += 1
  _why[why || 'unknown'] = (_why[why || 'unknown'] || 0) + 1
}

/** Tests: the counts from zero (doubleBuffer __resetDoubleBufferStatsForTests). */
export function __resetSamePictureStatsForTests() {
  Object.assign(_stats, { let: 0, refused: 0, walks: 0, memo: 0, near: 0 })
  for (const k of Object.keys(_why)) delete _why[k]
}

/** Does a drawn row of `rows[0..from]` hold at least the volume `v`? (Newest first, and the first one answers: on most charts it
 *  is a few weeks back, so the older rows are not read.) */
function _loudBefore(rows, from, v) {
  for (let i = from; i >= 0; i--) { const b = rows[i]; if (b && b.v >= v && isRthBar(b.t)) return true }
  return false
}

function _walk(now, drawn, tf, max) {
  let i = now.length - 1
  let j = drawn.length - 1
  let n = 0
  let near = 0
  let nv = -1, nt = 0, dv = -1, dt = 0   // the highest volume among the equal rows, and its bar: the store's, the drawn
  let prev = Infinity
  const end = (why) => {
    // is the gold bar (the highest volume held, the earliest of equals: chartDerived highestVolumeBar) the same bar on both
    // sides, or older than the equal rows on both? (0: older)
    const gold = n > 0 && (_loudBefore(now, i, nv) ? 0 : nt) !== (_loudBefore(drawn, j, dv) ? 0 : dt)
    if (near) _stats.near += 1
    return { n, end: why, gold, near }
  }
  for (;;) {
    if (n >= max) return end('enough')
    let x = null
    let y = null
    for (; i >= 0; i--) { x = now[i]; if (!x || typeof x.t !== 'number') return end('row'); if (isRthBar(x.t)) break }
    for (; j >= 0; j--) { y = drawn[j]; if (!y || typeof y.t !== 'number') return end('row'); if (isRthBar(y.t)) break }
    if (i < 0 || j < 0) return end(i < 0 && j < 0 ? 'whole' : 'older')
    if (x !== y) {
      if (x.t !== y.t) return end(offGrid(x.t, tf) || offGrid(y.t, tf) ? 'offgrid' : 'missing')
      if (x.c !== y.c || x.h !== y.h || x.l !== y.l || x.o !== y.o) return end('price')
      if (x.v !== y.v) {
        if (n === 0 || !_volumeNear(x.v, y.v)) return end('volume')
        near += 1
      }
    }
    if (offGrid(x.t, tf)) return end('offgrid')
    if (!(x.t < prev)) return end('order')
    prev = x.t
    if (x.v >= nv) { nv = x.v; nt = x.t }   // (newest first: the earliest of equals wins)
    if (y.v >= dv) { dv = y.v; dt = y.t }
    n += 1; i -= 1; j -= 1
  }
}

/** Both arrays from the newest row back, as a regular-hours chart draws them: `n` equal drawn rows, and what ended the
 *  walk: 'whole' (both ran out: every drawn row equal), 'older' (one holds older rows), 'enough' (`max` rows are equal; the
 *  rest is not compared), or the difference met at row
 *  n + 1 ('missing', 'price', 'volume', 'offgrid', 'order', 'row'). `gold`: see above. Remembered per pair. */
export function samePictureWalk(now, drawn, tf, max = Infinity) {
  let m = _memo.get(now)
  const known = m ? m.get(drawn) : undefined
  if (known !== undefined && (known.end !== 'enough' || known.n >= max)) { _stats.memo += 1; return known }
  _stats.walks += 1
  const w = _walk(now, drawn, String(tf), max)
  if (!m) { m = new WeakMap(); _memo.set(now, m) }
  m.set(drawn, w)
  return w
}

/**
 * Would the normal switch draw the picture the hidden chart shows? null: yes. Else why not: 'off' (the switch), 'ext',
 * 'tf', 'dated', 'reads' (the chart draws something this module cannot answer for), 'need', 'bars', 'long', or the
 * walk's own answer ('missing', 'price', 'volume', 'offgrid', 'order', 'row'), 'short' (the equal rows do not cover the
 * view), 'reach' (they do not cover what its studies read), 'gold'.
 * @param {{tf, ext, cutoff, anchor, bars, rowsBack}} report  the hidden chart's last committed pass
 * @param {Array|null} now  the rows the store holds for that chart now
 * @param {number} need  the drawn rows the view needs (paintLog viewNeed)
 */
export function samePictureRefusal(report, now, need) {
  if (!pressSamePictureOn()) return 'off'
  if (report.ext) return 'ext'
  if (!TFS.has(String(report.tf))) return 'tf'
  if (report.cutoff || report.anchor) return 'dated'
  if (typeof report.rowsBack !== 'number' || !(report.rowsBack >= 0)) return 'reads'   // (the chart cannot say)
  if (!(need > 0)) return 'need'
  const drawn = report.bars
  if (!Array.isArray(now) || !Array.isArray(drawn) || !now.length || !drawn.length) return 'bars'
  if (now.length > SAME_PICTURE_MAX || drawn.length > SAME_PICTURE_MAX) return 'long'
  const cover = Math.max(need, 2 * (sessionRows(report.tf, 'rth') || 0))
  const w = samePictureWalk(now, drawn, report.tf, Math.max(cover, report.rowsBack + need - VIEW_LOOKBACK_ROWS))
  if (w.end === 'whole') { if (!(w.n > 0)) return 'bars' }
  else if (w.n < cover) return w.end === 'older' ? 'short' : w.end
  else if (report.rowsBack > w.n - need + VIEW_LOOKBACK_ROWS) return 'reach'
  return w.gold ? 'gold' : null
}
