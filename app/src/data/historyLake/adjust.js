// Split adjustment for decoded history-lake bars. The browser half of tools/history_lake/factors.py
// (THE RULE is written there; this file applies the same arithmetic and is pinned to it by
// adjust.test.js against values the Python reference produced).
//
//   ratio      = split_to / split_from
//   f(D)       = product of the ratios of every split executed strictly AFTER ET calendar date D
//   adj price  = raw price / f(D)        adj volume = raw volume * f(D)
//
// A split table is `[[execution_date 'YYYY-MM-DD', ratio], ...]`, ascending (what the symbol index
// carries as `splits`). Pieces stay raw on disk and at the edge: a new split changes one small
// table, never a piece.
import { serverVolume } from '../deviceStore/price'

const NY_HOUR = typeof Intl !== 'undefined'
  ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' })
  : null

/** Epoch seconds of 00:00 America/New_York on an ISO calendar date. */
export function etMidnightEpoch(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '')
  if (!m) throw new Error(`not an ISO date: ${JSON.stringify(iso)}`)
  // 05:00 UTC is midnight in standard time and 01:00 in daylight time
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], 5) / 1000
  if (!NY_HOUR) return guess
  const hour = Number(NY_HOUR.format(new Date(guess * 1000)))
  return guess - hour * 3600
}

/** A usable table from whatever the index holds: ascending, finite positive ratios, no 1.0. */
export function cleanSplitTable(table) {
  if (!Array.isArray(table)) return []
  const rows = []
  for (const row of table) {
    if (!Array.isArray(row) || row.length < 2) continue
    const [date, ratio] = row
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0 || ratio === 1) continue
    rows.push([date, ratio])
  }
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  return rows
}

/** The table as time segments: `[{ before: epoch seconds | Infinity, factor }]` ascending. A bar
 *  with `t < before` (and not below the previous segment's `before`) takes that factor; the last
 *  segment is `{ before: Infinity, factor: 1 }`. */
export function segmentFactors(table) {
  const rows = cleanSplitTable(table)
  const out = []
  for (let i = 0; i < rows.length; i++) {
    let f = 1
    for (let k = i; k < rows.length; k++) f *= rows[k][1]
    out.push({ before: etMidnightEpoch(rows[i][0]), factor: f })
  }
  out.push({ before: Infinity, factor: 1 })
  return out
}

/** f for one bar time. */
export function factorAt(segments, t) {
  for (const s of segments) if (t < s.before) return s.factor
  return 1
}

/**
 * Split-adjust float columns IN PLACE. `cols` is `{ t, o, h, l, c, v }` (t ascending epoch
 * seconds; o/h/l/c/v Float64Arrays, as `toFloats` returns). Returns `cols`.
 */
export function adjustColumns(cols, table) {
  const segs = segmentFactors(table)
  if (segs.length === 1) return cols
  const { t, o, h, l, c, v } = cols
  const n = t.length
  let si = 0
  for (let i = 0; i < n; i++) {
    const ti = t[i]
    while (ti >= segs[si].before) si++
    const f = segs[si].factor
    if (f === 1) {
      // every later bar is on the current basis only when this is the LAST segment
      if (si === segs.length - 1) break
      continue
    }
    o[i] /= f; h[i] /= f; l[i] /= f; c[i] /= f; v[i] *= f
  }
  return cols
}

// ── THE 30m / 60m / 60e VOLUME OF A SPLIT-ADJUSTED LAKE BAR IS BARS-API'S (2026-12-22) ─────────────────────────────────
// bars-api stores its 15m bars split-adjusted (Massive `adjusted=true`) as whole shares (`bars_fetch._safe_volume`,
// `int(v)`), and its 30m / 60m / 60e are the SUM of those stored 15m bars' whole shares (`bars_fetch._aggregate_buckets`
// via `_derive_from_stored_base`; `_session_resample_hourly` for 60e). The lake applies that rule to RAW volumes
// (tools/history_lake/server_volume.py), so on the device a split-adjusted 30m / 60m bar was the raw sum times f,
// truncated ONCE (`adjustColumns` then historyFeed `lakeBar` -> serverVolume): trunc(f * Σ v15), where bars-api answers
// Σ trunc(f * v15). With a factor other than a whole number (a reverse split, a compound) the device bar carried up to a
// share per 15m bar MORE than bars-api's (the 2026-12-22 wrong-candle sweep, class i1: NA 2022, AGD 2013, REK 2018,
// +2 / +3 shares on a 60m), and a lake-first chart repainted when bars-api's answer landed, prices identical.
// THE RULE HERE: a split-adjusted 30 / 60 / 60e bar's volume = Σ over the lake's 15m bars of its bucket of each one's
// split-adjusted whole shares, serverVolume(v15 * f): exactly the volume the device gives that 15m bar itself, so the
// device's 60m is the sum of the device's 15m, as bars-api's is of its own. tests/test_history_lake_rollup_fixture.py
// pins the fixture's numbers to bars-api's functions; adjust.rollup.test.js / source.rollup.test.js pin this code to it.
// ⛔ ONLY WHERE IT IS PROVABLY THAT BUCKET: a bar's 15m bars (those from its start, before the next bar and inside its
// span) must sum, raw and in whole shares, to the bar's own raw volume (which server_volume.py made exactly that sum),
// and share its factor. Otherwise (a 15m piece missing or cut, a bucket the 15m do not hold) the bar keeps the old rule.
// A bar with f = 1 is never touched: an unadjusted symbol's bars are what they were.
// ⛔ NOT COVERED (the server's own inconsistency, reported 2026-12-22): rows bars-api stored BEFORE a split and then
// rescaled in place (`split_auto` -> `bars_sqlite` `v = CAST(round(v * f) AS INTEGER)`, each of 15 / 30 / 60 on its own)
// are round(f * stored v) per timeframe, not this sum; no device rule can tell those rows from fetched ones.

/** The series whose volume bars-api rolls up from its stored 15m bars, and the widest bucket of each (seconds). */
export const ROLLED_SPAN = Object.freeze({ '30': 1800, '60': 3600, '60e': 3600 })
export const ROLL_BASE = '15'
/** ⭐ THE FIRST ET DAY OF FRACTIONAL VENDOR VOLUMES (tools/history_lake/server_volume.py FRACTIONAL_FROM, pinned equal by
 *  tests/test_history_lake_rollup_fixture.py). Before it every lake volume is whole shares. */
export const FRACTIONAL_VOLUME_FROM = '2026-02-23'

/**
 * ⚡ WHERE THE TWO RULES CAN DIFFER AT ALL (review of #6030 F1). With a WHOLE-number f and whole-share 15m volumes (every
 * day before FRACTIONAL_VOLUME_FROM), int(f * Σ v15) and Σ int(f * v15) are the same integer, exactly: the 15m read
 * would change nothing (most of the deep history of the forward-split names: NVDA, AAPL, TSLA, ~20 yearly pieces each).
 * So the 15m bars are read, and a bar is rolled up, only where f is not a whole number, or from that day on with any
 * f other than 1. Returns those spans, `[[lo, hi)]` epoch seconds ascending (empty: nothing to roll up). */
export function rollSpans(table) {
  const segs = segmentFactors(table)
  const cut = etMidnightEpoch(FRACTIONAL_VOLUME_FROM)
  const out = []
  let lo = -Infinity
  for (const s of segs) {
    if (s.factor !== 1) {
      const from = Number.isInteger(s.factor) ? Math.max(lo, cut) : lo
      if (from < s.before) out.push([from, s.before])
    }
    lo = s.before
  }
  return out
}

/** Does the bar at `t` with factor `f` (≠ 1) need its 15m bars: rollSpans' rule for one bar. */
function rollable(t, f, cut) {
  return !Number.isInteger(f) || t >= cut
}

/**
 * The split-adjusted whole-share volumes bars-api gives the RAW `series` (30 / 60 / 60e) bars `cols`, built from the RAW
 * 15m bars `base` of the same symbol (both `{ t, v }` columns ascending, as source.js joins them, BEFORE adjustColumns).
 * Returns a Float64Array the length of `cols.t` (NaN: keep the bar's volume as adjustColumns makes it), or null when no
 * bar has a factor other than 1.
 */
export function rolledVolumes(cols, base, table, series) {
  const span = ROLLED_SPAN[series]
  if (!span || !base) return null
  const segs = segmentFactors(table)
  if (segs.length === 1) return null
  const { t, v } = cols
  const bt = base.t
  const bv = base.v
  const n = t.length
  const m = bt.length
  const out = new Float64Array(n).fill(NaN)
  const cut = etMidnightEpoch(FRACTIONAL_VOLUME_FROM)
  let si = 0
  let j = 0
  let any = false
  for (let i = 0; i < n; i++) {
    const ti = t[i]
    while (ti >= segs[si].before) si++
    const f = segs[si].factor
    if (f === 1) {
      if (si === segs.length - 1) break
      continue
    }
    if (!rollable(ti, f, cut)) continue              // the old rule's number is already bars-api's
    const end = Math.min(i + 1 < n ? t[i + 1] : Infinity, ti + span, segs[si].before)
    while (j < m && bt[j] < ti) j++
    let raw = 0
    let adj = 0
    let k = j
    for (; k < m && bt[k] < end; k++) {
      raw += serverVolume(bv[k])
      adj += serverVolume(bv[k] * f)
    }
    if (k > j && raw === v[i]) { out[i] = adj; any = true }
    j = k
  }
  return any ? out : null
}
