// ── REPLAY STEPPER: one candle per step, every timeframe (owner 12-08 D/W/M; 12-09 intraday) ──────────────────────────
//
// Date replay (Tools → Replay, the Scanner's "Replay this day", the chart toolbar's Replay button) keeps ONE shared
// cutoff day: every linked chart hides the bars after it. The step bar's ‹ › (and ← →, and ▶ playback) move that
// cutoff. Everything here is pure: it reads the chart's LOADED bars (never the server) and answers the next cutoff.
//
//   · D / W / M: the cutoff moves to the NEXT / PREVIOUS loaded bar's own date, so exactly one candle appears or
//     disappears. A W/M bar's `t` is its period's first day and StockChart keeps a bar whose `t` is on or before the
//     cutoff, so the cutoff always lands on a bar's own `t`: a period is never cut part-way by the stepper.
//   · Intraday (owner 12-09): ONE CANDLE too. The cutoff then carries a New York time, 'YYYY-MM-DDTHH:MM' (the newest
//     shown candle's START), and the chart keeps the bars starting at or before it. A plain 'YYYY-MM-DD' cutoff is that
//     day's close (every bar of it). The window is fetched ENDING at `load` (useBarSnapshotBars.chartKeyFor `to=`), so
//     StockChart keeps `load` ONE SESSION AHEAD of the shown day (replayPrefetchLoad): the next candle is always held,
//     and a step never waits on the server. A step onto the newest loaded session names the next `load` with it.
//   · Linked D/W/M charts under a timed cutoff: the cutoff day's candle shows once that session closed (16:00); before,
//     the chart ends on the day before. W/M keep their period's candle (its `t` is the period's first day), as before.
//   · `load` (the fetch anchor) only ever moves forward. D/W/M on the BarStore read the plain full-depth key (`load` is
//     never needed); the legacy selector fetches D/W/M `to=` the cutoff, so its first step past the start loads
//     through today once.

export const REPLAY_SPEEDS = [1, 2, 5, 10]
/** One step per 1000/speed ms (candles — or intraday days — per second). */
export const replayIntervalMs = (speed) => Math.round(1000 / (REPLAY_SPEEDS.includes(speed) ? speed : 1))

const _ET_FMT = typeof Intl !== 'undefined' ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }) : null
const etDay = (unixSec) => {
  const d = new Date(unixSec * 1000)
  return _ET_FMT ? _ET_FMT.format(d) : d.toISOString().slice(0, 10)
}
/** A bar's calendar day ('YYYY-MM-DD'): D/W/M `t` is a date string, intraday `t` is unix seconds (its New York day). */
export const barDay = (b) => (typeof b?.t === 'number' ? etDay(b.t) : String(b?.t ?? '').slice(0, 10))
const _ET_HM = typeof Intl !== 'undefined'
  ? new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : null
const etHM = (unixSec) => {
  const d = new Date(unixSec * 1000)
  return _ET_HM ? _ET_HM.format(d) : d.toISOString().slice(11, 16)
}
/** A bar's replay key: D/W/M its date ('YYYY-MM-DD'); intraday its New York start, 'YYYY-MM-DDTHH:MM'. */
export const barKey = (b) => (typeof b?.t === 'number' ? `${etDay(b.t)}T${etHM(b.t)}` : String(b?.t ?? '').slice(0, 10))
/** Does the cutoff carry a time ('YYYY-MM-DDTHH:MM')? */
export const cutoffHasTime = (c) => typeof c === 'string' && c.length > 10
/** The cutoff's day. */
export const cutoffDay = (c) => (c ? String(c).slice(0, 10) : null)
/** Unix seconds of a New York 'YYYY-MM-DDTHH:MM' (the first match of the EDT / EST offsets). */
export function etKeyToUnix(key) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(key || ''))
  if (!m) return NaN
  const asUtc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) / 1000
  for (const off of [4, 5]) { const u = asUtc + off * 3600; if (barKey({ t: u }) === key.slice(0, 16)) return u }
  return asUtc + 5 * 3600
}
/**
 * The bar filter: is bar `b` shown under `cutoff`? (StockChart's replay filter and every step read this one rule.)
 * Build it once per cutoff (`replayBarFilter`): a timed cutoff compares intraday bars by unix seconds.
 */
export function replayBarFilter(cutoff, tf) {
  if (!cutoff) return () => true
  const day = cutoffDay(cutoff)
  if (!cutoffHasTime(cutoff)) return (b) => (typeof b?.t === 'number' ? etDay(b.t) <= day : String(b?.t ?? '').slice(0, 10) <= day)
  const u = etKeyToUnix(cutoff)
  const closed = cutoff.slice(11, 16) >= '16:00'
  const period = String(tf) === 'W' || String(tf) === 'M'
  return (b) => {
    if (typeof b?.t === 'number') return b.t <= u
    const d = String(b?.t ?? '').slice(0, 10)
    return d < day || (d === day && (period || closed))
  }
}
/** Today in New York. */
export const etToday = (nowMs = Date.now()) => etDay(Math.floor(nowMs / 1000))

const addDays = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
/** The next weekday after `iso`. */
export function nextWeekday(iso) {
  let d = addDays(iso, 1)
  for (let i = 0; i < 3; i++) {
    const wd = new Date(`${d}T12:00:00Z`).getUTCDay()
    if (wd !== 0 && wd !== 6) break
    d = addDays(d, 1)
  }
  return d
}
/** The first day of the period after the one holding `iso`: D the next weekday, W next Monday, M the 1st of next month. */
export function nextPeriodStart(iso, tf) {
  const t = String(tf || 'D')
  if (t === 'W') {
    const wd = new Date(`${iso}T12:00:00Z`).getUTCDay()   // 0 Sun … 6 Sat
    return addDays(iso, ((8 - wd) % 7) || 7)
  }
  if (t === 'M') {
    const [y, m] = iso.split('-').map(Number)
    return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`
  }
  return nextWeekday(iso)
}

/** Index of the last loaded bar shown under `cutoff` (-1 when none). Bars are in time order. */
export function lastShownIndex(bars, cutoff, tf) {
  if (!Array.isArray(bars) || !bars.length || !cutoff) return -1
  const shown = replayBarFilter(cutoff, tf)
  let lo = 0, hi = bars.length - 1, ans = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (shown(bars[mid])) { ans = mid; lo = mid + 1 } else hi = mid - 1
  }
  return ans
}

/**
 * The intraday window's anchor to hold ONE session past the shown candle, or null when it already does (or there is
 * nothing newer than today). StockChart asks this once the bars are in and steps `load` to it, the view unchanged.
 */
export function replayPrefetchLoad({ bars, cutoff, load, today = etToday(), force = false }) {
  if (!cutoff || !load || !Array.isArray(bars) || !bars.length || load >= today) return null
  const lastDay = barDay(bars[bars.length - 1])
  const shownDay = cutoffDay(cutoff)
  if (lastDay > shownDay) return null                       // the next session is already held
  // the window ending at `load` has not landed yet: never a run of anchors ahead of the data. (`force`: a step past
  // every loaded candle, which also moves past a market holiday's empty window; playback waits for its bars.)
  if (lastDay < load && !force) return null
  const next = nextWeekday(lastDay > load ? lastDay : load)
  const to = next > today ? today : next
  return to > load ? to : null
}

/**
 * The cutoff one step from `cutoff`, or null when there is nowhere to go (the first bar, or the newest bar there is).
 * @param {object} o
 * @param {Array<{t: string|number}>} o.bars  the chart's loaded bars, in time order, BEFORE the cutoff filter
 * @param {boolean} o.intraday
 * @param {string} o.tf        the chart's timeframe ('D' | 'W' | 'M' | an intraday code)
 * @param {string} o.cutoff    the cutoff shown now ('YYYY-MM-DD')
 * @param {string|null} o.load the day the loaded window was fetched to (the replay's load anchor), or null
 * @param {1|-1} o.dir
 * @param {string} [o.today]   New York today ('YYYY-MM-DD')
 * @returns {{view: string, load: string|null}|null}
 */
export function replayStepTarget({ bars, intraday = false, tf = 'D', cutoff, load = null, dir, today = etToday() }) {
  if (!cutoff || !Array.isArray(bars) || !bars.length || (dir !== 1 && dir !== -1)) return null
  const n = bars.length
  const i = lastShownIndex(bars, cutoff, tf)
  if (!intraday) {
    if (dir < 0) return i > 0 ? { view: barDay(bars[i - 1]), load: null } : null
    if (i + 1 < n) return { view: barDay(bars[i + 1]), load: null }
    return pastWindow({ bars, load, today, next: nextPeriodStart(cutoff, tf), loadTo: today })
  }
  // intraday: one candle. Back = the candle before the newest shown one; forward = the next loaded candle, and when that
  // lands on the newest loaded session, the window's next anchor with it (the session after stays held).
  if (dir < 0) return i > 0 ? { view: barKey(bars[i - 1]), load: null } : null
  if (i + 1 < n) {
    const view = barKey(bars[i + 1])
    const ahead = replayPrefetchLoad({ bars, cutoff: view, load, today })
    return { view, load: ahead }
  }
  // past every loaded candle (the prefetch has not landed yet): ask for the next session, the view unchanged
  const ahead = replayPrefetchLoad({ bars, cutoff, load, today, force: true })
  return ahead ? { view: cutoff, load: ahead } : null
}

// Past the newest loaded bar: load more only when the loaded bars END at the window's anchor and that anchor is
// before today (a window fetched `to=` the cutoff); otherwise the newest bar there is is already shown.
function pastWindow({ bars, load, today, next, loadTo }) {
  if (!load) return null
  const lastDay = barDay(bars[bars.length - 1])
  if (lastDay > load || load >= today || next > today) return null
  return { view: next, load: loadTo > today ? today : loadTo }
}

/** `steps` steps at once (the UCT Agent's "forward 5 bars"): the loaded bars only — never a load. */
export function replayStepMany({ bars, intraday, tf, cutoff, load, dir, steps, today }) {
  let at = cutoff
  for (let s = 0; s < steps; s++) {
    const t = replayStepTarget({ bars, intraday, tf, cutoff: at, load, dir, today })
    if (!t || t.view === at) break
    at = t.view
    if (t.load) break
  }
  return at !== cutoff ? at : null
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** The step bar's date: "Mar 14, 2008"; a month chart "Mar 2008"; a week chart "Week of Mar 10, 2008"; an intraday
 *  candle "Mar 14, 2008 · 10:35 AM" (its New York start). */
export function replayDateLabel(iso, tf) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return ''
  const y = iso.slice(0, 4), m = MONTHS[Number(iso.slice(5, 7)) - 1], d = Number(iso.slice(8, 10))
  if (String(tf) === 'M') return `${m} ${y}`
  if (String(tf) === 'W') return `Week of ${m} ${d}, ${y}`
  const hm = /T(\d{2}):(\d{2})/.exec(iso)
  if (hm) {
    const h = Number(hm[1]), h12 = h % 12 || 12
    return `${m} ${d}, ${y} · ${h12}:${hm[2]} ${h < 12 ? 'AM' : 'PM'}`
  }
  return `${m} ${d}, ${y}`
}

/** The workspace's replay (ChartsWorkspace): off. */
export const NO_REPLAY = Object.freeze({ cutoff: null, load: null, origin: null })
/** A replay started (or cleared) at `iso`: shown, loaded and started at the one day. */
export const replayStartedAt = (iso) => (iso ? { cutoff: iso, load: iso, origin: iso } : NO_REPLAY)

/**
 * The view after a replay step (StockChart updateChart): the logical range from before the step, kept as it was, so
 * the bar spacing and the scroll do not move. Only when the newest candle would leave it does it move: past the right
 * edge it scrolls just far enough for that candle to sit one bar inside; stepped back out past the left edge, it is
 * pinned to the chart's usual newest-candle seat by `pin(width, lastIdx)`.
 * @param {{from: number, to: number}|null} base  the visible logical range before the step
 * @param {number} lastIdx                         the newest shown bar's index after the step
 * @param {(width: number, lastIdx: number) => {from: number, to: number}} [pin]
 * @returns {{from: number, to: number}|null}
 */
export function replayStepFrameOf(base, lastIdx, pin) {
  if (!base || !Number.isFinite(base.from) || !Number.isFinite(base.to) || !(lastIdx >= 0)) return null
  const { from, to } = base
  const w = to - from
  if (!(w > 0)) return null
  if (lastIdx > to - 1) { const d = lastIdx - (to - 1); return { from: from + d, to: to + d } }
  if (lastIdx < from + 1) return pin ? pin(w, lastIdx) : null
  return { from, to }
}

/** The workspace's replay after a step to `view` (ChartsWorkspace stepReplayTo): only the shown day moves, and the load
 *  day only ever moves FORWARD (a step back re-filters bars already held). Off stays off. */
export function replayStepped(r, view, load = null) {
  if (!r?.cutoff || !view) return r
  const nextLoad = load && (!r.load || load > r.load) ? load : r.load
  return r.cutoff === view && r.load === nextLoad ? r : { ...r, cutoff: view, load: nextLoad }
}

/** Does ← / → / Space go to the replay? Only while it is on, never while a drawing is selected (the arrows nudge it),
 *  and once per key press (where every chart answers keys, the first chart takes it). */
export function replayKeyAllowed({ on, drawingSelected, handled }) {
  return !!on && !drawingSelected && !handled
}
