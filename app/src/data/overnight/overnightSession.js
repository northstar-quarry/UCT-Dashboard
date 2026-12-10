// ⭐ THE OVERNIGHT SESSION RULE, CLIENT SIDE (2026-12-10).
//
// US exchanges run an overnight session, 21:00 to 04:00 New York on the nights of Sunday to Thursday (live
// 2026-12-06). It is modelled as [20:00, 04:00): the consolidated tape starts at 21:00, the private venues at 20:00.
// An overnight session belongs to the trading day it ENDS in (Sunday 21:00 is Monday's session), so it exists exactly
// when that day is a trading day: none on a Friday or Saturday night, none on the eve of a holiday.
//
// ONE RULE, TWO LANGUAGES: this mirrors `api/services/overnight_session.py`, and both read one case list
// (`tests/fixtures/overnight_session_cases.json`: `overnightSession.test.js` here, `tests/test_overnight_session.py`
// there). Change one, change the other and the case list.
//
// The bar store never holds an overnight bar (`barStore/extendedSession.js` drops everything outside 04:00 to the
// extended close). Overnight bars are their own series (`GET /api/overnight-bars`), laid between the extended sessions
// by a chart in the 24-hour view only (`components/chart/useOvernightBars.js`).
import { etOffsetSec, etDateOf, etMinuteOfDay } from '../../components/chart/barTime'
import { isTradingDay } from '../../lib/marketClock/sessionCalendar.js'

export const OVERNIGHT_OPEN_MIN = 20 * 60    // 20:00 ET: the modelled open, and the hour the trading day rolls
export const OVERNIGHT_CLOSE_MIN = 4 * 60    // 04:00 ET: the extended session takes over
/** Seconds added to an ET chart time so that `Math.floor(t / 86400)` changes at 20:00 ET, the hour the trading day
 *  rolls, instead of at midnight. For a bar inside 04:00 to 20:00 it names the same day as the unshifted key. */
export const TRADING_DAY_SHIFT_SEC = 4 * 3600

/** The trading day ('YYYY-MM-DD') whose overnight session holds unix second `sec`, or null when none does. */
export function overnightTradeDate(sec) {
  const n = Number(sec)
  if (!Number.isFinite(n)) return null
  const s = Math.floor(n)
  const e = etOffsetSec(s)
  const local = s + e
  const m = Math.floor((((local % 86400) + 86400) % 86400) / 60)
  const midnight = Math.floor(local / 86400) * 86400 - e      // the ET date's midnight, as a unix second
  let day
  if (m >= OVERNIGHT_OPEN_MIN) day = etDateOf(midnight + 36 * 3600)        // noon of the NEXT ET date
  else if (m < OVERNIGHT_CLOSE_MIN) day = etDateOf(midnight + 12 * 3600)   // noon of this ET date
  else return null
  return isTradingDay(day) ? day : null
}

/** Does unix second `sec` lie inside an overnight session? (mirror of `overnight_session.inside`) */
export function inOvernightSession(sec) {
  return overnightTradeDate(sec) !== null
}

/** Overnight rows ({t: unix seconds, o, h, l, c, v}, 1 or 5 minute) as `minutes`-minute bars. Buckets are anchored at
 *  20:00 ET, the session's own start, NEVER at the extended session's 04:00: anchored there a 3-hour bucket of 21:00
 *  bars would start at 19:00, the time of an extended bar. Every bucket start lies in [20:00, 04:00), so no overnight
 *  bar shares a time with an extended one at any bucket size. The SAME array when no bucketing is needed.
 *  ⛔ COUNTED FROM THIS SESSION'S 20:00, ACROSS MIDNIGHT (200 names vs the vendor, 2026-12-10). The shared session
 *  resampler counts from the anchor on each bar's OWN calendar day, which its sessions never leave; this one does, and
 *  a size that does not divide 24 hours (65 and 195 minutes are on the menu) re-cut every bucket at midnight. */
export function resampleOvernight(rows, minutes, sourceMinutes) {
  if (!Array.isArray(rows) || rows.length === 0) return rows || []
  if (!(minutes > sourceMinutes)) return rows
  const out = []
  let cur = null
  for (const r of rows) {
    const into = (etMinuteOfDay(r.t) - OVERNIGHT_OPEN_MIN + 1440) % 1440   // minutes since the session's 20:00
    const t = r.t - (into % minutes) * 60
    if (cur && cur.t === t) {
      if (r.h > cur.h) cur.h = r.h
      if (r.l < cur.l) cur.l = r.l
      cur.c = r.c
      cur.v += r.v || 0
    } else out.push(cur = { t, o: r.o, h: r.h, l: r.l, c: r.c, v: r.v || 0 })
  }
  return out
}

/** `base` (the chart's bars, time order) with `overnight` rows laid in by time. An overnight row whose time a base
 *  row already holds is dropped: the store's bar wins. The SAME `base` array when there is nothing to lay in. */
export function mergeOvernight(base, overnight) {
  if (!Array.isArray(base) || base.length === 0) return base
  if (!Array.isArray(overnight) || overnight.length === 0) return base
  const out = new Array(base.length + overnight.length)
  let i = 0, j = 0, k = 0
  // Overnight history is short: nothing older than the first base bar is drawn (it would sit left of the loaded
  // history, joined to nothing).
  const first = base[0].t
  while (j < overnight.length && overnight[j].t < first) j++
  if (j >= overnight.length) return base
  while (i < base.length && j < overnight.length) {
    const a = base[i].t, b = overnight[j].t
    if (a < b) out[k++] = base[i++]
    else if (b < a) out[k++] = overnight[j++]
    else { out[k++] = base[i++]; j++ }
  }
  while (i < base.length) out[k++] = base[i++]
  while (j < overnight.length) out[k++] = overnight[j++]
  out.length = k
  return out
}
