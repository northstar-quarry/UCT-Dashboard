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
//   3. THE MEMBER'S DRAWINGS STAND ON THOSE ROWS (the review of #6772). The drawing overlay finds a point's place by its bar:
//      a point older than the first row is pinned to that row, so a trend line that starts there moves when older rows
//      join, and an anchored VWAP is not drawn before its bar is there. The chart gives the time of the oldest bar its
//      drawings stand on (`drawingsFrom` in its report, asked at the press: a drawing is made between passes), and the
//      walk goes on to that bar, DRAWING_ROWS at most. Unless every drawn row is equal, a drawing that starts before the
//      equal ones is refused ('drawing'). A horizontal line is a price alone and never counts.
//   4. WHAT THE LIBRARY AND THE LAYOUT MAKE OF THEM STANDS TOO (found on the extended view, asked of every chart alike):
//      THE TIME LABELS, and the grid lines under them. The library picks them from the left end of the series: a label is left out
//        when it stands within a label's width of the last one kept, so a few rows more years ago can move every label in
//        view (days 7 to 26 bars apart under wider labels: every second day is kept, and WHICH ones follows from the
//        first). They stand when the equal rows hold a period start that is kept whatever came before it (`labelsStand`); when
//        every drawn row is equal there is nothing to follow from. ⛔ Among the rows THE LIBRARY HOLDS: a long series is handed
//        to it from a window's start on (windowedChart renderWindowRows), and a start left of that is not in it (the review
//        of #6818). The chart says how many newest rows it holds at least (`heldRows` in its report).
//      THE PANES' HEIGHTS. A chart's first drawing plans them before the library has sized its panes, the next one again
//        (engine/binder verifyPendingLayout has the measurement), and they move by a pixel or two. The chart says whether its
//        next drawing plans the same (`panesStand` in its report). Asked last, whatever the rows are ('panes').
//      THE PREVIOUS DAY'S LINES. Drawn from a whole session only (prevDayLevelsPrimitive), and equal rows prove it whole on both
//        sides alike. What the rows do not show: a chart that has NO LINE YET, for older rows may be on their way, is not
//        the finished picture; and one whose lines stand on the store's word that nothing older exists stands as long as
//        the store says so. The chart answers (`prevDayStands` in its report): 'levels', whatever the rows are.
// Never asked of: the 24-hour view (the chart answers null), a custom timeframe, a replay cutoff, a date anchor.
//
// ⚡⚡ (2026-12-29) THE EXTENDED-HOURS VIEW, AND D / W / M: EVERY ROW IS DRAWN. Members' default is extended hours on, and on boards like
// theirs all 4,008 hidden charts refused 'stale' were these (42% extended intraday, 58% D / W / M, none a regular-hours one).
// A switch of its own (pressSwitch pressSamePictureWideOn, off). Nothing is skipped here; the rows differ FAR BACK: the
// server's answer puts 1 to 35 rows among a device copy's ~615, or restates a closed bar of years ago. So the rows
// compared are the ones the picture is made of, and no flat 600:
//   candles, volume, the shading, the session breaks: the bars across the view (`seen.span`) and EDGE_ROWS more
//   the studies: `rowsBack` left of those. The previous day's and the pre-market levels: the newest two sessions
//   the gold bar, the drawings, the time labels and the panes: as above
//   the newest bar may differ while it trades (`seen.forming`: live ticks paint it; doubleBuffer barsCurrentButTail's
//     reason), never on W / M (their bar stays open when nothing trades), never when it could take or lose the gold
//   everything else on the chart is drawn from the quote, the clock or the settings, which a row far back does not move
//
// ⛔ A regular-session row OFF THE GRID is folded into its bucket before it is drawn (offGridBars): refused, not folded
// here. An off-grid row outside the session folds into a bucket outside the session (09:30 and the close are bucket
// starts on every grid), so it is dropped either way.
//
// ⛔ A VOLUME IS EXACT, AS A PRICE IS. An allowance for closed bars the server restates by a hair was built and taken out
// (2026-12-29, the review of #6772): of 109 recorded refusals 3 differed in volumes alone, by 0.002%, 0.105% and 0.392%, so
// 0.1% would have kept one of them, and it was the one place where the later re-render could move a drawn bar.
// ⚡ (2027-01-01, pressSwitch `uct.press.softVolume`) ...BUT FOR A FEW SHARES IN A BAR NOBODY SEES AND NOTHING READS. The history files
// a chart's older rows come from count a bar's volume a share or two apart from the device's copy. In the regular-hours view a
// volume may differ by SOFT_SHARES in a row that is
//   left of the view (and its edge) by more than any study reads back (`rowsBack`: the volume average, the 52-week high and the
//     session's VWAP are in it), so no number on screen is made from it, and
//   older than every bar a drawing stands on (an anchored VWAP adds up the volumes from its own bar on).
// Its time and prices are exact as ever, a thin bar's volume too, and the gold bar has to be the same one on both sides. The store's
// volume comes with the re-render after the paint, off screen.
//
// COST: the walk stops at the rows the picture needs (`max`: the view, two sessions, the studies' reach; then a drawing's first
// bar), whatever the arrays hold, and a pair is walked once: remembered by the arrays' identity (doubleBuffer `_eqMemo`'s
// reason: a bar array is one revision, never written again). Older rows are read for their volume alone, for the gold bar.
// Rails: samePicture.test.js.
import { isRthBar, toChartTime } from './barTime'
import { offGrid } from './offGridBars'
import { sessionRows } from './historyLookback'
import { VIEW_LOOKBACK_ROWS } from './paintLog'
import { pressSamePictureOn, pressSamePictureWideOn, pressSoftVolumeOn } from './pressSwitch'

/** The longest array asked about (doubleBuffer BARS_EQUAL_MAX): a longer one is refused. */
export const SAME_PICTURE_MAX = 60_000
/** How many drawn rows the walk goes back for a drawing's first bar; one that starts before them is refused. */
export const DRAWING_ROWS = 3000
/** The native intraday timeframes: the only ones whose rows are a key's own rows cut to the session. */
const TFS = new Set(['1', '5', '15', '30', '60'])
/** ...and the ones whose rows are named by a date. */
const DATE_TFS = new Set(['D', 'W', 'M'])
/** Bars beyond the view's width that its left edge draws from: the one it cuts, the one a line comes in from, that one's previous
 *  close, and the half bar by which two views may differ (doubleBuffer viewParity). */
export const EDGE_ROWS = 4
/** How many shares a volume may differ by in a row that is off screen and read by nothing. Measured 2027-01-01, a month of hour bars of
 *  1,011 popular names, the device's copy against the history files: of 148,724 with equal prices 57,728 differ by one or two shares,
 *  454 by three or four, and 12,003 by more (other trades counted: another bar). Only where both volumes are 1,000 times that or more:
 *  one unbroken scroll or zoom back right after the press reaches such a row before the store's volume does, and in a thin bar two
 *  shares are a column's height (the review of #7133). */
export const SOFT_SHARES = 2

const _memo = new WeakMap()   // now -> WeakMap(drawn -> walk)
const _stats = { let: 0, refused: 0, walks: 0, memo: 0 }
const _why = {}
/** What the rule did, per PRESS (noteDecision): `let` presses it swapped, `refused` presses it did not; the two together
 *  are the presses the whole-array rules refused. `walks` / `memo`: pairs walked, asks answered from memory. A live object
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
  Object.assign(_stats, { let: 0, refused: 0, walks: 0, memo: 0 })
  for (const k of Object.keys(_why)) delete _why[k]
}

/** Does a drawn row of `rows[0..from]` hold at least the volume `v`? (Newest first, and the first one answers: on most charts it
 *  is a few weeks back, so the older rows are not read.) */
function _loudBefore(rows, from, v, every) {
  for (let i = from; i >= 0; i--) { const b = rows[i]; if (b && b.v >= v && (every || isRthBar(b.t))) return true }
  return false
}

function _walk(now, drawn, tf, max, from, every, forming, soft) {
  let i = now.length - 1
  let j = drawn.length - 1
  let n = 0
  let top = -1, was = -1   // the highest volume among the equal rows, on either side (not the same once one differs by a few shares)
  let at = -1, atWas = -1   // ...and its row, the earliest of equals
  let prev = Infinity
  let live = null   // the forming bar, when the two sides differ in it: the larger of its two volumes
  let met = false   // a bar whose volume alone differs was met: only then do `soft` and `from` decide anything
  const dated = DATE_TFS.has(tf)
  const is = dated ? 'string' : 'number'
  const end = (why) => {
    // would the gold bar (the highest volume held, the earliest of equals: chartDerived highestVolumeBar) stand among the
    // equal rows on one side and be older than them on the other?
    const older = n > 0 && _loudBefore(now, i, top, every)
    const gold = n > 0 && (older !== _loudBefore(drawn, j, was, every) || (!older && at !== atWas) || (live !== null && !(live < top)))
    return { met, w: { n, end: why, gold, since: prev } }
  }
  for (;;) {
    if (n >= max && (prev <= from || n >= DRAWING_ROWS)) return end('enough')
    let x = null
    let y = null
    for (; i >= 0; i--) { x = now[i]; if (!x || typeof x.t !== is) return end('row'); if (every || isRthBar(x.t)) break }
    for (; j >= 0; j--) { y = drawn[j]; if (!y || typeof y.t !== is) return end('row'); if (every || isRthBar(y.t)) break }
    if (i < 0 || j < 0) return end(i < 0 && j < 0 ? 'whole' : 'older')
    if (x !== y) {
      if (x.t !== y.t) return end(!dated && (offGrid(x.t, tf) || offGrid(y.t, tf)) ? 'offgrid' : 'missing')
      const no = x.c !== y.c || x.h !== y.h || x.l !== y.l || x.o !== y.o ? 'price' : x.v !== y.v ? 'volume' : null
      if (no && forming && n === 0) live = Math.max(x.v, y.v)
      else if (no) {
        if (no === 'volume') met = true
        if (!(no === 'volume' && n >= soft && x.t < from && Math.min(x.v, y.v) >= 1000 * SOFT_SHARES && Math.abs(x.v - y.v) <= SOFT_SHARES)) return end(no)
      }
    }
    if (!dated && offGrid(x.t, tf)) return end('offgrid')
    if (n > 0 && !(x.t < prev)) return end('order')
    prev = x.t
    if (!(live !== null && n === 0)) { if (x.v >= top) { top = x.v; at = n } if (y.v >= was) { was = y.v; atWas = n } }
    n += 1; i -= 1; j -= 1
  }
}

/** Both arrays from the newest row back, as a chart draws them (regular hours; `every`: the extended view, every row; `forming`:
 *  the newest bar is still trading, and may differ; `soft`: from this row back a volume may differ by SOFT_SHARES): `n` equal drawn rows, and what ended the
 *  walk: 'whole' (both ran out: every drawn row equal), 'older' (one holds older rows), 'enough' (`max` rows are equal, and
 *  those back to the time `from`; the rest is not compared), or the difference met at row
 *  n + 1 ('missing', 'price', 'volume', 'offgrid', 'order', 'row'). `since`: the time of the oldest equal row. `gold`: see
 *  above. Remembered per pair. */
export function samePictureWalk(now, drawn, tf, max = Infinity, from = Infinity, { every = false, forming = false, soft = Infinity } = {}) {
  let m = _memo.get(now)
  const mode = (every ? 1 : 0) + (forming ? 2 : 0)
  const held = m ? m.get(drawn) : undefined
  const known = held && held.mode === mode && (!held.met || (held.soft === soft && held.from === from)) ? held.w : undefined
  if (known !== undefined && (known.end !== 'enough' || (known.n >= max && (known.since <= from || known.n >= DRAWING_ROWS)))) { _stats.memo += 1; return known }
  _stats.walks += 1
  const { met, w } = _walk(now, drawn, String(tf), max, from, every, forming, soft)
  if (!m) { m = new WeakMap(); _memo.set(now, m) }
  m.set(drawn, { mode, met, soft, from, w })
  return w
}

const _month = (t) => { const d = new Date(toChartTime(t) * 1000); return d.getUTCFullYear() * 12 + d.getUTCMonth() }
/** The hour, the day, the month and the year a row stands in, as the library weighs a mark (a date as it is, a time on the
 *  chart's clock). Each one's starts are starts of the one before it too. */
const _periods = [
  (t) => (typeof t === 'string' ? t : Math.floor(toChartTime(t) / 3600)),
  (t) => (typeof t === 'string' ? t : Math.floor(toChartTime(t) / 86400)),
  (t) => (typeof t === 'string' ? t.slice(0, 7) : _month(t)),
  (t) => (typeof t === 'string' ? t.slice(0, 4) : Math.floor(_month(t) / 12)),
]
const _labelMemo = new WeakMap()   // drawn -> Map('n|view|wide|every' -> do they stand): a press asks up to three times
/**
 * Do the time labels of the newest `view` rows follow from the newest `n` rows alone, whatever stands before those? (Rows as
 * they are drawn: `every` as in the walk.)
 * The library (tick marks, `buildMarksImpl`) keeps marks from the highest weight (year, month, day, then the hours) down, each from
 * the left, and leaves one out within `wide` bars of a kept one. Take the start of a period (hour, day, month, year) with no other
 * start of that kind in the `wide` rows before it: whatever is kept further left cannot reach it or anything after it, and a
 * lighter mark gives way to it; so from it on every choice is made among rows both charts hold. It has to stand at the
 * view's left edge or before, and those `wide` rows among the equal ones.
 */
export function labelsStand(rows, n, view, wide, every = true) {
  if (!(wide > 0)) return false
  const key = `${n}|${view}|${wide}|${every}`
  let m = _labelMemo.get(rows)
  if (!m) { m = new Map(); _labelMemo.set(rows, m) }
  if (!m.has(key)) m.set(key, _labelsStand(rows, n, view, wide, every))
  return m.get(key)
}
function _labelsStand(rows, n, view, wide, every) {
  const last = _periods.map(() => -1)   // the last start met of each kind, in drawn rows back from the newest
  let newer = null   // the drawn row after this one, `k - 1` back
  for (let i = rows.length - 1, k = 0; i >= 0 && k < n; i--) {
    const t = rows[i].t
    if (!every && !isRthBar(t)) continue
    if (newer !== null && k - 1 >= view) {
      let p = 0
      for (; p < _periods.length && _periods[p](newer) !== _periods[p](t); p++) {
        if (last[p] >= 0 && k - 1 - last[p] >= wide) return true
        last[p] = k - 1
      }
      for (; p < _periods.length; p++) if (last[p] >= 0 && k - last[p] >= wide) return true
    }
    newer = t; k += 1
  }
  return false
}

/**
 * Would the normal switch draw the picture the hidden chart shows? null: yes. Else why not: 'off' (the switch),
 * 'ext' / 'tf' (that view's own switch is off, or a custom timeframe), 'dated', 'reads' (the chart draws something this module cannot answer for), 'need', 'bars', 'long', or the
 * walk's own answer ('missing', 'price', 'volume', 'offgrid', 'order', 'row'), 'short' (the equal rows do not cover the
 * view), 'reach' (they do not cover what its studies read), 'drawing' (a drawing starts before them), 'labels' (nor what
 * the time labels follow from), 'gold', 'levels' (its previous day's lines are not the finished ones), 'panes' (its next
 * drawing sizes them anew).
 * @param {{tf, ext, cutoff, anchor, bars, rowsBack, drawingsFrom, labelRows, heldRows, prevDayStands, panesStand}} report  the hidden chart's last committed pass
 * @param {Array|null} now  the rows the store holds for that chart now
 * @param {number} need  the drawn rows the view needs (paintLog viewNeed)
 * @param {{span, forming}|null} seen  the extended view's, and D / W / M's: how many bars wide the view is (paintLog memberViewSpan; not known:
 *   `need` stands), and does the store call the newest bar forming
 */
export function samePictureRefusal(report, now, need, seen = null) {
  const tf = String(report.tf)
  const dated = DATE_TFS.has(tf)
  const every = dated || !!report.ext
  if (!(every && pressSamePictureWideOn())) {
    if (!pressSamePictureOn()) return 'off'
    if (report.ext) return 'ext'
    if (dated) return 'tf'
  }
  if (!dated && !TFS.has(tf)) return 'tf'
  if (report.cutoff || report.anchor) return 'dated'
  if (typeof report.rowsBack !== 'number' || !(report.rowsBack >= 0)) return 'reads'   // (the chart cannot say)
  if (!(need > 0)) return 'need'
  const drawn = report.bars
  if (!Array.isArray(now) || !Array.isArray(drawn) || !now.length || !drawn.length) return 'bars'
  if (now.length > SAME_PICTURE_MAX || drawn.length > SAME_PICTURE_MAX) return 'long'
  const span = every && seen && seen.span > 0 ? Math.ceil(seen.span) + EDGE_ROWS : null
  const view = span ?? need - VIEW_LOOKBACK_ROWS
  const cover = Math.max(span ?? need, 2 * (sessionRows(tf, every ? 'extended' : 'rth') || 0))
  const from = typeof report.drawingsFrom === 'function' ? report.drawingsFrom() : dated ? '' : -Infinity   // (a chart that does not say: every row)
  const mode = { every, forming: every && tf !== 'W' && tf !== 'M' && !!seen?.forming, soft: !every && pressSoftVolumeOn() ? view + EDGE_ROWS + report.rowsBack : Infinity }
  let max = Math.max(cover, report.rowsBack + view)
  let w = samePictureWalk(now, drawn, tf, max, from, mode)
  if (w.end === 'whole') { if (!(w.n > 0)) return 'bars' }
  else if (w.n < cover) return w.end === 'older' ? 'short' : w.end
  else if (report.rowsBack > w.n - view) return 'reach'
  else if (!(w.since <= from)) return 'drawing'
  else {
    const wide = typeof report.labelRows === 'function' ? report.labelRows() : null
    const edge = span ?? view + EDGE_ROWS
    // (asked at both ends of what the view's width may be: a wide one is handed fewer screens)
    const held = typeof report.heldRows === 'function' ? Math.min(report.heldRows(edge), report.heldRows(edge - EDGE_ROWS - 1)) : 0
    while (!(held > 0) || !labelsStand(drawn, Math.min(w.n, held), edge, wide, every)) {   // (further back, while the rows go on being equal)
      if (w.end !== 'enough' || !(wide > 0) || !(held > 0) || w.n >= DRAWING_ROWS) return 'labels'
      max = Math.max(max, w.n) * 2
      w = samePictureWalk(now, drawn, tf, max, from, mode)
      if (w.end === 'whole') break
    }
  }
  if (w.gold) return 'gold'
  if (typeof report.prevDayStands !== 'function' || report.prevDayStands() !== true) return 'levels'
  return typeof report.panesStand === 'function' && report.panesStand() === true ? null : 'panes'
}
