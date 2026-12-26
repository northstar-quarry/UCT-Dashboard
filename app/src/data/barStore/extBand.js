// ⛔⛔ (2026-12-26) THE EXTENDED-HOURS BAND: rows of a REGULAR-HOURS copy below the extended session's rows on a shared key.
//
// 1 / 5 / 15 / 30 share ONE store key between the two sessions (deviceStore/extHours.js), and the server's rows of those
// keys hold both sessions whatever the chart asked (bar_contract.cache_key: "an rth and an eth 5m chart hold byte-identical
// rows"). The device's main pack holds the REGULAR session only. Its rows older than the server's first answer stood on
// the entry as the only rows of those days, and the lake, which only ever PREPENDS (rows older than the oldest held:
// reducer applyScrollBack / the restSeen branch of applyLocal / historyPrepend.prependOlder), could never add the pre- and
// post-market bars there. An extended chart drew those days without them, once, and saved them to IndexedDB that way.
//
// A BAND DAY is an ET day the entry holds rows of below the extended session's oldest row, EVERY ONE of them a regular-hours
// device copy's alone (`dv`, reducer `_localIngest` / `_notDeviceAlone`; a saved one: persist `d: 1`). (review of #6538, F2)
// Never a guess from the minutes: a thin name's real day with no pre- or post-market trade, held from the lake, the server
// or a saved copy, is whole. Only a copy saved before the device mark was written (persist meta without `dv`) is judged by
// its minutes (`legacyBandRow`: no pre/post-market row and no lake row that day), once: the restore marks it whole. The
// band is cut at its NEWEST such day: that day and everything older go (one contiguous series is left, never a hole
// drawn as contiguous), and the lake or the server's extended windows bring that depth back in both sessions.
// Pure. Read by the reducer (the first extended answer, applyRest) and by persist (a saved copy restored for an extended
// view, decodeEntry).
import { isRthBar, toChartTime } from '../../components/chart/barTime'
import { parseKey } from './types'

/** The rows of the device's main (regular-hours) pack (api/services/ffseed.py `DEFAULT_DEPTH`): how far back a band can
 *  reach, so the look is bounded (a thin name's old day with no pre/post-market trade is not read as one). */
export const DEVICE_PACK_RTH_ROWS = 1000
const RTH_ROWS_A_DAY = Object.freeze({ 1: 390, 5: 78, 15: 26, 30: 13 })
/** How many ET days below the extended rows are looked at for `tf`: the main pack's depth in days, and two more. */
export const bandDaysOf = (tf) => (RTH_ROWS_A_DAY[tf] ? Math.ceil(DEVICE_PACK_RTH_ROWS / RTH_ROWS_A_DAY[tf]) + 2 : 0)

/** Does store key `key` hold both sessions in one entry (1 / 5 / 15 / 30; never 60 / 60e / D / W / M)? */
export function sharedSessionKey(key) {
  const p = parseKey(key)
  return !!p && p.session == null && p.window == null && RTH_ROWS_A_DAY[p.tf] != null
}

const _tOf = (b) => b.t
/** The default band row: a regular-hours device copy's row alone (`dv`). */
export const deviceBandRow = (b) => b.dv === true
/** (persist decodeEntry, a copy saved before the device mark) a row that may be a band row: not the lake's, and at a
 *  regular-session minute. A real day with no pre/post-market trade looks the same: used once per such copy. */
export const legacyBandRow = (b, t) => !b.lk && isRthBar(t)
const _day = (t) => Math.floor(toChartTime(t) / 86400)

/**
 * The time of the newest row of the newest BAND DAY of `bars` (sorted by time) below `below` (unix s), or null when there
 * is none within the main pack's depth (`bandDaysOf`). `tOf`: a row's unix-second time (a stored row's may need `normT`);
 * `bandRow(row, t)`: may the row be the band's (default: a regular-hours device copy's alone). A day is a band day when
 * every row of it is. `adjacent`: only a band that reaches up to `below` counts (the look stops at the first whole day),
 * the guess a copy saved before the device mark is judged by: the device's band always ends where the server's rows begin.
 * Every row at or before the returned time is the band or older.
 */
export function extBandEnd(bars, below, tf, { tOf = _tOf, bandRow = deviceBandRow, adjacent = false } = {}) {
  const maxDays = bandDaysOf(String(tf))
  if (!maxDays || !Array.isArray(bars) || !bars.length || !Number.isFinite(below)) return null
  let lo = 0, hi = bars.length - 1, i = -1
  while (lo <= hi) { const m = (lo + hi) >> 1; if (tOf(bars[m]) < below) { i = m; lo = m + 1 } else hi = m - 1 }
  for (let days = 0; i >= 0 && days < maxDays; days++) {
    const last = tOf(bars[i])
    const day = _day(last)
    let whole = false
    for (; i >= 0; i--) {
      const b = bars[i], t = tOf(b)
      if (_day(t) !== day) break
      if (!bandRow(b, t)) whole = true
    }
    if (!whole) return last
    if (adjacent) return null
  }
  return null
}
