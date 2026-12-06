/**
 * "Today's moves" (was "Your charts vs prior close") — the Today meter card (owner 2026-12-01): one row per panel the member
 * has up, each a diverging bar of today's change. Pure and framework-free (`todayMeters.test.js`).
 *
 * ⭐ COMPARABLE ACROSS UNITS. A % above a moving average moves in points, net advancers in hundreds,
 * new highs in tens — so each change is divided by THAT metric's typical daily move: the median
 * absolute day-over-day change over the last TYPICAL_SESSIONS stored daily rows. The bar then reads
 * "how big is today's move for this metric": ±1 = a typical day (a faint tick), capped at ±CAP.
 * A metric with no daily history (an intraday-only count, or a universe whose daily rows this page
 * does not hold) falls back to today's own intraday range, and says so.
 */
import { panelDef, clipToSession, seriesStats, dayRange, changeTone, changeToneOf } from './intradayPanels'

export const TYPICAL_SESSIONS = 60
export const CAP = 3
const MIN_DIFFS = 10

const num = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

/** A panel's daily value from one stored row: the metric, or a pair's net (good side − other side). */
export function dailyValueOf(def, row) {
  if (!def || !row) return null
  if (def.series.length === 1) return num(row[def.series[0].key])
  const a = num(row[def.series[0].key]), b = num(row[def.series[1].key])
  return a == null || b == null ? null : a - b
}

/**
 * Median |day-over-day change| over the newest `n` stored sessions. `rows` newest-first; a live row
 * (`_live`) is not a session yet and is skipped. null when there are too few readings.
 */
export function typicalMove(def, rows, n = TYPICAL_SESSIONS) {
  const vals = []
  for (const r of rows ?? []) {
    if (r?._live) continue
    vals.push(dailyValueOf(def, r))
    if (vals.length > n) break
  }
  const diffs = []
  for (let i = 1; i < vals.length; i++) {
    if (vals[i] != null && vals[i - 1] != null) diffs.push(Math.abs(vals[i - 1] - vals[i]))
  }
  if (diffs.length < MIN_DIFFS) return null
  diffs.sort((x, y) => x - y)
  const m = diffs.length % 2 ? diffs[(diffs.length - 1) / 2] : (diffs[diffs.length / 2 - 1] + diffs[diffs.length / 2]) / 2
  return m > 0 ? m : null
}

/** A diverging bar: change in typical days, clamped to ±CAP; `width` is % of the HALF track. */
export function meterScale(change, unit) {
  if (!Number.isFinite(change) || !(unit > 0)) return null
  const days = change / unit
  const clamped = Math.max(-CAP, Math.min(CAP, days))
  return { days, clamped, width: (Math.abs(clamped) / CAP) * 100, capped: Math.abs(days) > CAP }
}

/** The ±1-typical-day tick's offset from the center, as % of the half track. */
export const TICK_AT = (1 / CAP) * 100

/**
 * The intraday reading of one panel: now, prior close (or the open), change; for a pair the net
 * (good side − other) of each. `path` = the session's {metric: [[t, v]]}; `priors` = {metric: close}.
 */
export function panelReading(def, path, priors, openEpoch) {
  if (!def) return null
  const st = def.series.map(s => {
    const pts = clipToSession(path?.[s.key], openEpoch)
    return { key: s.key, pts, stats: seriesStats(pts, priors?.[s.key] ?? null) }
  })
  if (st.some(s => !s.stats)) return null
  if (st.length === 1) {
    const s = st[0].stats
    return { now: s.now, base: s.base, baseIsPrior: s.baseIsPrior, change: s.change, range: s.hi - s.lo }
  }
  const [a, b] = st
  const now = a.stats.now - b.stats.now
  const base = a.stats.base - b.stats.base
  // The net's own intraday range, sample by sample (both series share the minute grid).
  const byT = new Map(b.pts.map(([t, v]) => [t, v]))
  const net = a.pts.filter(([t]) => byT.has(t)).map(([t, v]) => [t, v - byT.get(t)])
  const r = dayRange(net)
  return {
    now, base, change: now - base, baseIsPrior: a.stats.baseIsPrior && b.stats.baseIsPrior,
    range: r ? r.hi - r.lo : null, up: a.stats.now, down: b.stats.now,
  }
}

/**
 * One meter row. `dailyRows` are the universe's own stored daily rows (UCT's for UCT; [] for a
 * universe whose daily rows this page does not hold → the day-range fallback).
 */
export function meterRow(panel, reading, dailyRows) {
  const def = panelDef(panel?.id)
  if (!def || !reading) return null
  const typical = typicalMove(def, dailyRows)
  const unit = typical ?? (reading.range > 0 ? reading.range : null)
  const scale = meterScale(reading.change, unit)
  return {
    ...reading, def, typical, unit, scale,
    basis: typical != null ? 'typical' : unit != null ? 'range' : null,
    // (owner 2026-12-05) a lower-is-better custom metric falling is a gain
    tone: changeTone(reading.change, def.series.length === 1 ? changeToneOf(def.series[0]) : undefined),
  }
}
