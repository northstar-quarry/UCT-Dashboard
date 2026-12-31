// app/src/data/deviceStore/resample.js — W and M from the device store's D bars.
//
// ⭐ SERVED TO THE PAGE ONLY FROM A WHOLE D COPY WHOSE PERIOD IN PROGRESS IS KNOWN (zero-network PR 3.3, tfs.js
// DEVICE_WM_FROM_FULL_D): `deriveServed` below, called by source.js. Anything else is null (H1 of #2537: a shallow copy
// without today's bar dropped the week / month in progress and still read current).
//
// ⭐ ONE OWNER OF THE BUCKETING: utils/resampleBars (resampleDailyToWeekly / resampleDailyToMonthly),
// which mirrors the server's resamplers bar for bar (ISO-Friday week label, 1st-of-month label). This
// module only converts columns to that module's row shape and back.
//
// ⛔ THE OLDEST BUCKET IS DROPPED. The D file holds the newest N sessions, so its first week / month
// usually starts mid-period: that bucket's open (and maybe its high / low) would be wrong. Every other
// bucket is whole. (A week starting on a holiday Monday makes the dropped one whole too: one bar of a
// 70-week chart is the price of never drawing a wrong one.)
// ⛔ AND SO IS A NEWEST BUCKET WHOSE PERIOD HAS NOT ENDED by `through` (the unix second the D copy is
// complete up to): mid-week, the week's bar from the days so far is not the bar the server sends, and
// painted it would be rewritten. Week: ends after its label Friday; month: after its last day.

import { resampleDailyToWeekly, resampleDailyToMonthly } from '../../utils/resampleBars'
import { etDateLabel, etMinuteOfDay } from '../../components/chart/barTime'
import { sessionISO, prevSessionISO } from './sessions'

/** The D label ('YYYY-MM-DD') of a D bar time: 00:00 UTC of the label date (the store's rule), or
 *  any time during the ET session day (read as its ET date). */
export function dayLabelOf(t) {
  return t % 86400 === 0 ? new Date(t * 1000).toISOString().slice(0, 10) : etDateLabel(t)
}

const unixOfLabel = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 1000

/** The exclusive end (unix s, 00:00 UTC) of the W / M period labelled `t` (00:00 UTC of its label). */
export function periodEndOf(t, tf) {
  if (tf === 'W') return t + 86400
  const d = new Date(t * 1000)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000
}

/**
 * ⚡ (2026-12-10) THE SAME BUCKETS BY ARITHMETIC, for D columns as the store holds them (ascending, each `t` the 00:00 UTC of
 * its label; today's forming row may carry a time of its session, dayLabelOf): utils/resampleBars builds two Dates and two strings per day (10 ms for W from 5,000 days, 30 from 12,000,
 * in the key task of a switch); this is under 1 ms. Null for anything else (the caller then takes that module's own
 * path), and held to it value for value (resample.columns.test.js).
 */
export function bucketColumns(cols, tf) {
  const { t, o, h, l, c, v } = cols
  const n = t.length
  const ends = new Float64Array(n)                // each bucket's label; `m` of them
  const at = new Int32Array(n + 1)                // each bucket's first row
  let m = 0
  let label = NaN
  let next = -Infinity                            // the first day after the bucket being built
  let prev = -Infinity
  for (let i = 0; i < n; i++) {
    const x = t[i] % 86400 === 0 ? t[i] : unixOfLabel(dayLabelOf(t[i]))
    if (!(x > prev)) return null
    prev = x
    if (x >= next) {
      if (tf === 'W') {
        const day = x / 86400                     // (1970-01-01 was a Thursday: day + 3 counts from a Monday)
        const monday = day - (((day + 3) % 7) + 7) % 7
        label = (monday + 4) * 86400
        next = (monday + 7) * 86400
      } else {
        const d = new Date(x * 1000)
        label = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000
        next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000
      }
      at[m] = i
      ends[m++] = label
    }
  }
  at[m] = n
  const res = { t: ends.slice(0, m), o: new Float64Array(m), h: new Float64Array(m), l: new Float64Array(m),
    c: new Float64Array(m), v: new Float64Array(m) }
  for (let k = 0; k < m; k++) {
    const a = at[k]
    const z = at[k + 1]
    let hi = h[a]
    let lo = l[a]
    let vol = 0
    for (let i = a; i < z; i++) {
      if (h[i] > hi) hi = h[i]
      if (l[i] < lo) lo = l[i]
      vol += v[i] || 0
    }
    res.o[k] = o[a]; res.h[k] = hi; res.l[k] = lo; res.c[k] = c[z - 1]; res.v[k] = vol
  }
  return res
}

/** D columns → W ('W') or M ('M') columns, labels as unix s at 00:00 UTC. Null when nothing whole.
 *  `through`: drop a newest bucket whose period has not ended by then (see the header), unless `forming`:
 *  the D columns end with TODAY'S forming bar (deviceStore/forming.js), so the period in progress is built
 *  from every day of it so far and is kept, as the server's forming week / month is. */
export function deriveFromDaily(cols, tf, { through = null, forming = false, whole = false } = {}) {
  if (!cols || !cols.t?.length || (tf !== 'W' && tf !== 'M')) return null
  const fast = bucketColumns(cols, tf)
  if (fast) {
    const from = whole ? 0 : 1
    let to = fast.t.length
    if (!forming && through != null && to > from && periodEndOf(fast.t[to - 1], tf) > through) to--
    if (to <= from) return null
    const out = {}
    for (const c of COLS) out[c] = from === 0 && to === fast.t.length ? fast[c] : fast[c].slice(from, to)
    return out
  }
  const n = cols.t.length
  const rows = new Array(n)
  for (let i = 0; i < n; i++) {
    rows[i] = { t: dayLabelOf(cols.t[i]), o: cols.o[i], h: cols.h[i], l: cols.l[i], c: cols.c[i], v: cols.v[i] }
  }
  // `whole`: the D columns start at the series' first served bar, so the oldest bucket is the server's oldest too
  // (the server resamples the same days): kept. Otherwise it may start mid-period and is dropped (see the header).
  const all = tf === 'W' ? resampleDailyToWeekly(rows) : resampleDailyToMonthly(rows)
  const out = whole ? all : all.slice(1)
  if (!forming && through != null && out.length && periodEndOf(unixOfLabel(out[out.length - 1].t), tf) > through) out.pop()
  if (!out.length) return null
  const m = out.length
  const res = { t: new Float64Array(m), o: new Float64Array(m), h: new Float64Array(m), l: new Float64Array(m),
    c: new Float64Array(m), v: new Float64Array(m) }
  for (let i = 0; i < m; i++) {
    const b = out[i]
    res.t[i] = unixOfLabel(b.t); res.o[i] = b.o; res.h[i] = b.h; res.l[i] = b.l; res.c[i] = b.c; res.v[i] = b.v
  }
  return res
}

/** ET minute from which a session day counts as begun for W / M: 09:30, the REGULAR OPEN, the SERVER'S rule for when its
 *  daily (and so its W / M) may hold a row dated today. Before it the server's W / M are the previous sessions' days alone,
 *  whatever has traded pre-market:
 *    - the live daily poll writes NO row before the open (bars_live_store._daily_poll_once, asking
 *      massive._regular_session_has_opened_today: >= 09:30 ET on a trading day; the minute frames' DAILY section starts
 *      there too, and todays_daily_bar / the today pack ask the same rule);
 *    - W / M are derived from a stored daily that is current when it holds the PREVIOUS session before the open, today's
 *      from it (bars_fetch._wm_required_daily_ymd), each period keyed by bars_fetch._wm_key_of: on a Monday pre-market
 *      there is no bar for the new week, on the 1st of a month none for the new month, a Wednesday's week holds Mon + Tue.
 *  ⚰️ (2026-12-14) it was 04:00 (the pre-market open, on the guess that a vendor day row carries pre-market trades): every
 *  W / M was refused from 04:00 until the symbol's first print after the open (`wm-period`; Monday's 06:32-06:52 ET sweep:
 *  75.4% of boards with a W / M chart within 60 ms against 98.5% without), and the server's answer then equalled what the
 *  device held, bar for bar. From the open the copy must hold today's row (the server's own, live.js), as before. */
export const SESSION_BEGUN_MIN = 570

/** How old (s, against the page's server clock) the D copy's `through` may be when its `noDayRow` is what makes the period
 *  known: a minute's frame lands ~7-10 s after the minute, the snapshot poll runs every 30 s. Older, the word may be stale
 *  (the symbol may have printed since): refused, the server answers. */
export const NO_DAY_ROW_FRESH_S = 180

/**
 * Is the period in progress KNOWN from D columns `cols` at `nowMs`? Their last row is today's (forming, or the server's
 * own row after the close: live.js), or no session has begun since their last row: before the 09:30 ET open of a session
 * day (SESSION_BEGUN_MIN: pre-market included) the last row must be the previous session; on a day that is not a session,
 * the last session before it. Otherwise some
 * session's bar is missing from the copy and a W / M built from it would lack days the server's has.
 * ⭐ (2026-12-14) FROM THE OPEN, A COPY THE SERVER'S OWN DAILY SET SAYS HAS NO ROW TODAY (`noDayRow` === today, live.js):
 * the server's daily for the symbol then ends at the previous session too (bars_live_store.daily_rows_from_snapshot writes
 * no row for a snapshot `day` still zero; massive.todays_daily_bar appends none), and its W / M are that daily resampled
 * (bars_fetch._wm_overlay, `covered(t, "D")`: seen and CONTIGUOUS, its newest bar before today the previous session). So
 * the copy's last row must be the previous session, and the word recent (NO_DAY_ROW_FRESH_S). Before the open this is
 * the rule above. A copy with no such word (a symbol that printed, untrusted rows, a gap in the minutes) is refused, as
 * before: the server's row for today is not built here (live.js header).
 * ⭐ (2026-12-15) `quietThrough` ('YYYY-MM-DD'): the build's word that the copy has NO row after its last one through that
 * session (a series that ENDED: composeExceptions, only after it checked the copy's last row is the stated end). The copy
 * then reads as one whose last day is that session, every rule above unchanged.
 */
export function periodKnown(cols, nowMs, quietThrough = null) {
  const n = cols?.t?.length || 0
  if (!n) return false
  const nowSec = Math.floor(nowMs / 1000)
  const today = etDateLabel(nowSec)
  let last = dayLabelOf(cols.t[n - 1])
  if (typeof quietThrough === 'string' && quietThrough > last) last = quietThrough
  if (last === today) return true
  const begun = sessionISO(today) && etMinuteOfDay(nowSec) >= SESSION_BEGUN_MIN
  if (last !== prevSessionISO(today)) return false
  return !begun || (cols.noDayRow === today && Number.isFinite(cols.through) && nowSec - cols.through <= NO_DAY_ROW_FRESH_S)
}

/** The label time (unix s, 00:00 UTC) of the W / M period holding the day `iso` ('YYYY-MM-DD'): its ISO week's Friday,
 *  its month's first day (the server's keys: bars_fetch._wm_key_of). */
export function periodKeyOf(iso, tf) {
  const t = unixOfLabel(iso)
  if (tf === 'M') return Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, 1) / 1000
  const wd = new Date(t * 1000).getUTCDay() || 7          // Mon 1 .. Sun 7 (an ISO week ends on its Sunday)
  return t + (5 - wd) * 86400
}
/** The first day (unix s, 00:00 UTC) of the W / M period labelled `key`: the week's Monday, the month's first. */
export const periodStartOf = (key, tf) => (tf === 'W' ? key - 4 * 86400 : key)

/** Has a session begun since the session `asof` ('YYYY-MM-DD'), at `nowMs`? (periodKnown's own rule, read for a copy
 *  whose last day is `asof` and that carries no `noDayRow` word: false exactly when such a copy would know the period in
 *  progress. True: the D copy decides, periodKnown with its word included.) */
export function sessionBegunSince(asof, nowMs) {
  const nowSec = Math.floor(nowMs / 1000)
  const today = etDateLabel(nowSec)
  if (today <= asof) return false
  const begun = sessionISO(today) && etMinuteOfDay(nowSec) >= SESSION_BEGUN_MIN
  return begun || prevSessionISO(today) !== asof
}

/**
 * ⭐ THE ONE DOOR FOR A DEVICE W / M FROM ITS OWN PACK (tfs.DEVICE_WM_FROM_PACKS, 2026-12-02): {cols, why}.
 * `w`: the W / M pack's columns for the symbol (engine: `pack`, `asof` its as-of session, `whole`, `through`).
 * `d`: the device's D copy of the symbol, or null.
 *   - no session begun since `w.asof`: the pack's rows, unchanged (what the server answers until the next session);
 *   - otherwise the pack's rows BEFORE the period holding `w.asof`, then that period onward derived from the D copy's
 *     days since that period's first day. For every symbol the builder packs, the server's own rows from that period
 *     on are that derivation (api/services/ffseed.py wm_full_window), so the join is the server's answer. It needs a D
 *     copy whose period in progress is known (periodKnown) and which holds that period from its first day.
 * Never from a W / M copy that is not the symbol's whole series (the bar store takes no shallow W / M: persist.js).
 * `forming` (the tf) when the newest period has not ended by `nowMs`.
 * ⭐ (2026-12-10) AN EXCEPTIONS PACK (api/services/ffseed_wm_exceptions.py: not `whole`, its `seriesFrom` the server's history_rev):
 * the D copy's own weeks / months, with the pack's bars laid over them (`composeExceptions`).
 * ⭐ (2026-12-15) ...and for a series that ENDED (`w.endedOn`, codec.endedOf) the same, through its last session.
 */
export function composeServed(w, d, tf, nowMs) {
  if (tf !== 'W' && tf !== 'M') return { cols: null, why: 'tf' }
  if (!w || !w.t?.length) return { cols: null, why: 'no-pack' }
  if (w.pack !== true || typeof w.asof !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(w.asof)) return { cols: null, why: 'wm-not-pack' }
  if (w.whole !== true) return composeExceptions(w, d, tf, nowMs)
  const n = w.t.length
  const key = periodKeyOf(w.asof, tf)
  if (w.t[n - 1] !== key) return { cols: null, why: 'wm-pack-tail' }      // the builder's rule; a file that breaks it serves nothing
  const nowSec = Math.floor(nowMs / 1000)
  let out
  if (!sessionBegunSince(w.asof, nowMs)) {
    out = { t: w.t, o: w.o, h: w.h, l: w.l, c: w.c, v: w.v, through: w.through }
  } else {
    if (!d || !d.t?.length) return { cols: null, why: 'no-daily' }
    if (!periodKnown(d, nowMs)) return { cols: null, why: 'wm-period' }
    const start = periodStartOf(key, tf)
    const m = d.t.length
    let i = 0
    while (i < m && d.t[i] < start) i++
    // the D copy must hold the period from its first day: rows before it (or the whole series: a listing inside it),
    // the as-of session itself, and something of the period
    if (i >= m || (i === 0 && d.whole !== true)) return { cols: null, why: 'wm-daily-short' }
    const asofT = unixOfLabel(w.asof)
    let hasAsof = false
    for (let j = i; j < m && d.t[j] <= asofT; j++) if (d.t[j] === asofT) hasAsof = true
    if (!hasAsof) return { cols: null, why: 'wm-daily-asof' }
    // ⛔ NO HOLE AFTER THE AS-OF SESSION (review of #3718): every session from the copy's newest row back to the as-of
    // one is in the copy (the calendar's sessions, sessions.js). A D copy missing one would derive a week / month
    // without that day. A symbol that truly did not trade on a session is refused too: the server answers it.
    if (!_everySessionSince(d, w.asof)) return { cols: null, why: 'wm-daily-hole' }
    const part = {}
    for (const c of COLS) part[c] = d[c].subarray(i)
    const tail = deriveFromDaily(part, tf, { forming: true, whole: true })
    if (!tail || tail.t[0] !== key) return { cols: null, why: 'wm-derive' }
    const k = n - 1                                                        // the pack's rows before the as-of period
    out = {}
    for (const c of COLS) {
      const a = new Float64Array(k + tail[c].length)
      a.set(w[c].subarray(0, k), 0)
      a.set(tail[c], k)
      out[c] = a
    }
    out.through = d.through
    if (typeof d.noDayRow === 'string') out.noDayRow = d.noDayRow   // (the word travels: source.js, barStore/quietDaily)
  }
  out.whole = true
  if (w.build != null) out.build = w.build
  if (periodEndOf(out.t[out.t.length - 1], tf) > nowSec) out.forming = tf
  return { cols: out, why: 'ok' }
}
const COLS = ['t', 'o', 'h', 'l', 'c', 'v']

/** Is every session from the D copy's newest row back to `asof` in the copy (the calendar's sessions, sessions.js)? */
function _everySessionSince(d, asof) {
  let p = d.t.length - 1
  let label = dayLabelOf(d.t[p])
  let steps = 0
  while (label > asof) {
    if (p < 0 || dayLabelOf(d.t[p]) !== label || ++steps > 400) return false
    label = prevSessionISO(label)
    p--
  }
  return label === asof && p >= 0 && dayLabelOf(d.t[p]) === asof
}

/**
 * ⭐ W / M FROM THE D COPY AND THE BARS THE SERVER SERVES DIFFERENTLY (2026-12-10; api/services/ffseed_wm_exceptions.py). `w`: the
 * ticker's rows of the exceptions pack (every completed bar the server serves and this daily does not give, or, when there
 * is none, the newest completed one); its presence is the build's proof that daily + these bars IS the server's answer.
 * The proof was made on the D pack of the SAME build, so any other D copy answers null. `historyRev`: the server's
 * history_rev those bars were read at (barStore: an answer of another history replaces the copy).
 * ⭐ (2026-12-15) A SERIES THAT ENDED (`w.endedOn`: halted, acquired, thin; the server's daily for it ends on that session,
 * before the pack's as-of one, api/services/wm_served.py `ended_on`). The server's W / M for it are its STORED rows, and the
 * build proved them against this daily for EVERY period through the one holding that session (ffseed_wm_exceptions). So
 * the copy must END there (a row after it: the series trades again, 'wm-ended-moved', the server answers until the next
 * build, which no longer marks it), and its period in progress is known as for a copy whose last day is the as-of session
 * (periodKnown `quietThrough`: the build saw no row of it since; from the next session's open, live.js `noDayRow` says
 * so, as for every symbol).
 */
function composeExceptions(w, d, tf, nowMs) {
  if (!Number.isSafeInteger(w.seriesFrom)) return { cols: null, why: 'wm-shallow' }
  if (!d) return { cols: null, why: 'no-daily' }
  if (!w.build || w.build !== d.build) return { cols: null, why: 'wm-other-build' }
  const ended = Number.isSafeInteger(w.endedOn) ? w.endedOn : null
  if (ended != null && (!d.t?.length || unixOfLabel(dayLabelOf(d.t[d.t.length - 1])) !== ended
    || !(ended < unixOfLabel(w.asof)))) return { cols: null, why: 'wm-ended-moved' }
  const base = deriveServed(d, tf, nowMs, ended != null ? w.asof : null)
  if (!base.cols) return base
  if (ended == null && !_everySessionSince(d, w.asof)) return { cols: null, why: 'wm-daily-hole' }
  const b = base.cols
  const n = b.t.length
  const m = w.t.length
  let extra = 0
  for (let i = 0, j = 0; j < m; j++) {
    while (i < n && b.t[i] < w.t[j]) i++
    if (i >= n || b.t[i] !== w.t[j]) extra++
  }
  const out = {}
  for (const c of COLS) out[c] = new Float64Array(n + extra)
  for (let i = 0, j = 0, k = 0; i < n || j < m; k++) {
    const own = j >= m || (i < n && b.t[i] < w.t[j])
    const from = own ? b : w
    const at = own ? i : j
    for (const c of COLS) out[c][k] = from[c][at]
    if (own || (i < n && b.t[i] === w.t[j])) i++
    if (!own) j++
  }
  out.through = b.through
  if (typeof b.noDayRow === 'string') out.noDayRow = b.noDayRow
  out.whole = true
  out.historyRev = w.seriesFrom
  if (d.build != null) out.build = d.build
  if (b.forming) out.forming = b.forming
  return { cols: out, why: 'ok' }
}

/**
 * ⭐ THE ONE DOOR FOR A DEVICE W / M (tfs.DEVICE_WM_FROM_FULL_D): {cols, why}: W ('W') or M ('M') columns from a D copy
 * `d`, or null cols and the rule that refused. Only from a WHOLE copy (engine `whole`) whose period in progress is known
 * (periodKnown). The result carries the copy's `through` and `whole`, and `forming` (the tf) when its newest bucket's
 * period has not ended by `nowMs`: the store files that row as the developing bar (source.js formingT), as the server's
 * W / M answer has it. `quietThrough`: periodKnown's (composeExceptions, a series that ended), else null.
 */
export function deriveServed(d, tf, nowMs, quietThrough = null) {
  if (!d || !d.t?.length) return { cols: null, why: 'no-daily' }
  if (d.whole !== true) return { cols: null, why: 'wm-shallow' }
  if (!periodKnown(d, nowMs, quietThrough)) return { cols: null, why: 'wm-period' }
  const w = deriveFromDaily(d, tf, { forming: true, whole: true })
  if (!w) return { cols: null, why: 'wm-empty' }
  w.through = d.through
  if (typeof d.noDayRow === 'string') w.noDayRow = d.noDayRow
  w.whole = true
  const m = w.t.length
  if (periodEndOf(w.t[m - 1], tf) > Math.floor(nowMs / 1000)) w.forming = tf
  return { cols: w, why: 'ok' }
}
